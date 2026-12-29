import { defaultText } from '../i18n/index.ts';
import type { LateReceipt, StepRef } from '../protocol/actions.ts';
import { rejectedStep } from './action-result.ts';
import { isId, object, type Fields } from '../protocol/messages.ts';
import { batchOutcome, windowExpired, type BatchStep, type StepResult } from './batch.ts';
import { isNote, toolPolicy } from './tool-policy.ts';

export type Receipts = {window:string; steps:BatchStep[]; automatic?:true; detail?:string; modelBeforeAutomatic?:DecisionFeedback};
export type StepCorrection = {step:StepRef; receipt:LateReceipt};
type DecisionFeedback = {window:string; requestFailed?:true; automatic?:true; steps?:BatchStep[]; detail?:string};
type CorrectedStep = BatchStep & {window:string};
type TransportIssue = StepRef & Pick<BatchStep,'tool'|'state'|'detail'> & {window:string; reason:string};
export type Feedback = DecisionFeedback & {
    previousBatch?:Receipts; modelBeforeAutomatic?:DecisionFeedback; superseded?:true;
    corrections?:CorrectedStep[]; transportIssues?:TransportIssue[];
};
export type DecisionEntry = Fields & {window:string; outcome:string; steps?:BatchStep[]};

export function roundOutcome(steps: BatchStep[], missedAction = false) {
    // A local preference is neither a successful game action nor a reason to retry a passive request.
    if (missedAction) return 'failed';
    steps = steps.filter(step => step.tool !== 'set_speech_direction');
    if (steps.length && steps.every(step => step.state === 'success')) return 'success';
    // A failed delivery still blocks dependent tools. It neither earns a reset nor costs a decision failure.
    const failures = steps.filter(step => step.state === 'failed' && !step.transportFailure);
    if (failures.some(step => toolPolicy(step.tool).stopOnFailure)) return 'failed';
    // A late receipt or pending write can still turn an auxiliary error into partial success.
    if (failures.length && !steps.some(step =>
        ['success','unconfirmed','speech_ended','note_pending'].includes(step.state))) return 'failed';
    return 'incomplete';
}

export function afterRound(before: number, outcome: ReturnType<typeof roundOutcome>) {
    if (outcome === 'failed') return before+1;
    return outcome === 'success' ? 0 : before;
}

/** Map insertion order is request order. A late result replaces its round in place. */
export class FailureHistory {
    base = 0;
    readonly rounds = new Map<string,ReturnType<typeof roundOutcome>>();
    get count() {
        let count = this.base;
        for (const outcome of this.rounds.values()) count = afterRound(count,outcome);
        return count;
    }
    correct(batchId:string, steps:BatchStep[]) {
        if (this.rounds.has(batchId)) this.rounds.set(batchId,roundOutcome(steps));
    }
}

/** Project only the receipt summary, even when the checkpoint contains other command fields. */
export function transportSummaries(rows:unknown):TransportIssue[] | undefined {
    if (!Array.isArray(rows)) return;
    const issues:TransportIssue[] = [];
    for (const row of rows) {
        if (!object(row)) continue;
        const {window,batchId,index,tool,reason,state,detail} = row;
        if (isId(window) && typeof batchId === 'string' && typeof index === 'number' && Number.isSafeInteger(index) &&
            index >= 0 && typeof tool === 'string' && typeof reason === 'string' && typeof detail === 'string' &&
            (state === 'success' || state === 'failed' || state === 'unconfirmed' || state === 'speech_ended' ||
                state === 'expired' || state === 'skipped')) issues.push({window,batchId,index,tool,reason,state,detail});
    }
    return issues.length ? issues : undefined;
}

function transportSummary(window:string, step:BatchStep):TransportIssue | undefined {
    const {batchId,index,tool,state,detail} = step;
    const reason = step.transportIssue ?? (step.transportFailure ? detail : undefined);
    if (batchId && reason) return {window,batchId,index,tool,reason,state,detail};
}

export function mergeFeedback(previous:Feedback | undefined, next:Feedback, corrections = previous?.corrections):Feedback {
    const feedback = {...next,corrections:corrections?.length ? corrections : undefined,
        transportIssues:next.transportIssues ?? previous?.transportIssues};
    // Only fresh batches enqueue notices. A note completion can revise a batch after its notice was delivered.
    for (const batch of [next,next.previousBatch]) {
        if (!batch?.steps?.length) continue;
        const id = batch.steps[0].batchId;
        if (!id || id === previous?.steps?.[0]?.batchId || id === previous?.previousBatch?.steps?.[0]?.batchId) continue;
        for (const step of batch.steps) {
            if (step.state === 'success') continue;
            const issue = transportSummary(batch.window,step);
            if (issue && !feedback.transportIssues?.some(row => row.batchId === id && row.index === step.index))
                feedback.transportIssues = [...feedback.transportIssues ?? [],issue];
        }
    }
    // A failed inference must not erase the preceding batch's receipts.
    if (previous && !feedback.steps && !feedback.previousBatch) {
        const prior = previous.steps ? {window:previous.window,steps:previous.steps,automatic:previous.automatic,
            detail:previous.automatic ? previous.detail : undefined,modelBeforeAutomatic:previous.modelBeforeAutomatic} : previous.previousBatch;
        if (prior?.window === feedback.window) feedback.steps = prior.steps;
        else if (prior) feedback.previousBatch = prior;
        if (!feedback.automatic && feedback.window === previous.window) feedback.modelBeforeAutomatic = previous.modelBeforeAutomatic;
    }
    return feedback;
}

/** Retire exactly the immutable rows included in the dispatched request, leaving later changes pending. */
export function acknowledgeFeedback(feedback:Feedback, corrections:Feedback['corrections'], issues:Feedback['transportIssues']):Feedback {
    function remaining<T>(pending:T[] | undefined, sent:T[] | undefined) {
        if (!sent?.length || !pending) return pending;
        const rest = pending.filter(row => !sent.includes(row));
        return rest.length ? rest : undefined;
    }
    return {...feedback,corrections:remaining(feedback.corrections,corrections),
        transportIssues:remaining(feedback.transportIssues,issues)};
}

/** Replace only matching receipts in the current, preceding and pre-automatic results. */
function patchSteps(feedback:Feedback, matches:(step:BatchStep)=>boolean, steps:BatchStep[],
    automaticDetail?:string):Feedback {
    const patch = <T extends DecisionFeedback>(item:T):T =>
        item.steps?.some(matches) ? {...item,steps,detail:item.automatic ? automaticDetail ?? item.detail : item.detail} : item;
    const update = <T extends Feedback>(item:T):T => ({...patch(item),
        modelBeforeAutomatic:item.modelBeforeAutomatic && patch(item.modelBeforeAutomatic)});
    return {...update(feedback),previousBatch:feedback.previousBatch && update(feedback.previousBatch)};
}

export function noteFeedback(feedback:Feedback, window:string, batchId:string, steps:BatchStep[]):Feedback {
    const next = patchSteps(feedback,step => step.batchId === batchId,steps);
    const errors = steps.filter(step => isNote(step.tool) && (step.state === 'failed' || step.state === 'expired'));
    if (errors.length) next.corrections = [...feedback.corrections ?? [],...errors.map(step => ({...step,window}))];
    return next;
}

/** Compute the correction without starting a write, sending an action or changing the live window. */
export function correctDecision(entry:DecisionEntry, feedback:Feedback, step:StepRef, receipt:NonNullable<Awaited<LateReceipt>>,
    automaticLabel?:string,t = defaultText) {
    const matches = (item:BatchStep) => item.batchId === step.batchId && item.index === step.index;
    const unresolved = entry.steps?.find(item => matches(item) && (item.state === 'unconfirmed' || item.state === 'speech_ended'));
    if (!unresolved || !entry.steps) return;
    const correction:StepResult = receipt.state === 'accepted' ? {state:'success',detail:t('accepted')} : rejectedStep(receipt.code,unresolved.args,t);
    const resolved:BatchStep = {...unresolved,...correction,lateReceipt:{previous:unresolved.state,...receipt}};
    if (resolved.state === 'success' || windowExpired(resolved)) delete resolved.nextAction;
    const steps = entry.steps.map(item => matches(item) ? resolved : item);
    const outcome = entry.kind === 'automatic' && automaticLabel !== undefined ? automaticLabel+t('clauseSeparator')+correction.detail : batchOutcome(steps,t);
    const next = patchSteps(feedback,matches,steps,entry.kind === 'automatic' ? entry.reason+t('clauseSeparator')+outcome : undefined);
    next.corrections = [...feedback.corrections ?? [],{...resolved,window:entry.window}];
    // A late receipt may arrive after automatic actions have displaced the entire original batch.
    const issue = transportSummary(entry.window,resolved);
    if (issue) {
        const pending = feedback.transportIssues ?? [];
        const original = pending.find(row => row.window === entry.window && row.batchId === step.batchId && row.index === step.index);
        if (original) next.transportIssues = pending.map(row => row === original ? {...issue,reason:original.reason} : row);
        else if (!unresolved.transportIssue) next.transportIssues = [...pending,issue];
    }
    const decision:DecisionEntry = {...entry,outcome,steps};
    if (typeof entry.priorFailures === 'number') decision.failures = afterRound(entry.priorFailures,roundOutcome(steps));
    return {decision,feedback:next,resolved,steps};
}

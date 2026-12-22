import type { LateReceipt, State, StepRef } from '../protocol/actions.ts';
import { isId, type Fields } from '../protocol/messages.ts';
import { batchOutcome, windowExpired, type BatchStep, type StepResult } from './batch.ts';
import { isNote, toolPolicy } from './tool-policy.ts';

export type Receipts = {window:string; steps:BatchStep[]; automatic?:true; detail?:string; modelBeforeAutomatic?:DecisionFeedback};
export type StepCorrection = {step:StepRef; receipt:LateReceipt};
type DecisionFeedback = {window:string; steps?:BatchStep[]; detail?:string};
type CorrectedStep = BatchStep & {window:string};
export type Feedback = DecisionFeedback & {automatic?:true; previousBatch?:Receipts; modelBeforeAutomatic?:DecisionFeedback; corrections?:CorrectedStep[]};
export type DecisionEntry = Fields & {window:string; outcome:string; steps?:BatchStep[]};

export function roundOutcome(steps: BatchStep[]) {
    if (steps.length && steps.every(step => step.state === 'success')) return 'success';
    if (steps.some(step => step.state === 'failed' && toolPolicy(step.tool).stopOnFailure)) return 'failed';
    // A late receipt or pending write can still turn an auxiliary error into partial success.
    if (steps.some(step => step.state === 'failed') && !steps.some(step =>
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

export function holdsPendingBatch(step: StepResult) {
    if (step.state !== 'unconfirmed' || !step.commandId) return false;
    // A reopened choice with an unused sequence costs no batch unless a late receipt proves acceptance.
    const last = step.protocolCheck?.lastSequence;
    return !(step.nextAction && isId(step.sequence) && (last === null || isId(last) && BigInt(last) < BigInt(step.sequence)));
}

function rejectedStep(code: string, args: Fields): StepResult {
    if (code === 'stale_window' || code === 'deadline_passed') return {state:'expired',detail:code};
    if (code !== 'invalid_target') return {state:'failed',detail:code};
    const submitted = Object.entries(args).filter(([field]) => ['target','targets','helpers'].includes(field))
        .map(([field,value]) => field+'='+JSON.stringify(value)).join('、');
    return {state:'failed',detail:'invalid_target：服务端拒绝本次目标（'+submitted+'），请按最新候选座号、人数和技能规则重新选择'};
}

export function interruptedStep(state: State | undefined, code: string | undefined, args: Fields): StepResult {
    switch (state) {
        case 'failed': return rejectedStep(code ?? 'invalid_command',args);
        case 'signup_closed': return {state:'skipped',detail:'已保留原报名选择'};
        case 'speech_ended': return {state:'speech_ended',detail:'发言窗口已结束，交棒结果未确认'};
        case 'skill_reopened': return {state:'unconfirmed',detail:'原技能提交结果未确认',nextAction:'原选择已失效，请按当前可用行动重选'};
        case 'vote_reopened': return {state:'unconfirmed',detail:'原投票结果未确认',nextAction:'目标 '+args.target+' 号已失效，请按最新候选重新投票'};
        case 'action_invalidated': return {state:'unconfirmed',detail:'原行动结果未确认',nextAction:'原行动已失效，请按当前可用工具继续行动'};
        default: return {state:'unconfirmed',detail:code && code !== 'verification_closed' ? code : '未能确认本项结果'};
    }
}

export function mergeFeedback(previous:Feedback | undefined, next:Feedback, corrections = previous?.corrections):Feedback {
    const feedback = {...next,corrections:corrections?.length ? corrections : undefined};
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

/** Replace only matching receipts in the current, preceding and pre-automatic results. */
function patchSteps(feedback:Feedback, matches:(step:BatchStep)=>boolean, steps:BatchStep[],
    detail:(previous?:string)=>string | undefined = value => value):Feedback {
    const patch = <T extends DecisionFeedback>(item:T):T =>
        item.steps?.some(matches) ? {...item,steps,detail:detail(item.detail)} : item;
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
    automaticLabel?:string) {
    const matches = (item:BatchStep) => item.batchId === step.batchId && item.index === step.index;
    const unresolved = entry.steps?.find(item => matches(item) && (item.state === 'unconfirmed' || item.state === 'speech_ended'));
    if (!unresolved || !entry.steps) return;
    const correction:StepResult = receipt.state === 'accepted' ? {state:'success',detail:'已受理'} : rejectedStep(receipt.code,unresolved.args);
    const resolved:BatchStep = {...unresolved,...correction,lateReceipt:{previous:unresolved.state,...receipt}};
    if (windowExpired(resolved)) delete resolved.nextAction;
    const steps = entry.steps.map(item => matches(item) ? resolved : item);
    const outcome = automaticLabel ? automaticLabel+'，'+correction.detail : batchOutcome(steps);
    const next = patchSteps(feedback,matches,steps,detail =>
        entry.kind === 'automatic' && detail === entry.reason+'，'+entry.outcome ? entry.reason+'，'+outcome : detail);
    next.corrections = [...feedback.corrections ?? [],{...resolved,window:entry.window}];
    const decision:DecisionEntry = {...entry,outcome,steps};
    if (typeof entry.priorFailures === 'number') decision.failures = afterRound(entry.priorFailures,roundOutcome(steps));
    return {decision,feedback:next,resolved,steps};
}

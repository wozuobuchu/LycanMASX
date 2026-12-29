import { defaultText, type Translate } from '../i18n/index.ts';
import type { ToolCall } from './providers.ts';
import { isId, type Action, type Fields } from '../protocol/messages.ts';
import type { ProtocolCheck } from '../protocol/actions.ts';
import { actionKey, chatText, passWouldForfeitSkill, validSelection, type PassScope } from '../protocol/actions/rules.ts';
import { toolName } from './action-adapter.ts';
import type { RecallCursor, RecallSearch } from './context/recall.ts';
import { toolPolicy } from './tool-policy.ts';

type WireEvidence = {commandId?:string; sequence?:string; protocolCheck?:ProtocolCheck & {replays:number}; transportIssue?:string};
export type StepResult = WireEvidence & {state:'success'|'expired'|'failed'|'unconfirmed'|'speech_ended'|'skipped'|'note_pending';
    detail:string; nextAction?:string; invalidated?:true; transportFailure?:true; expiry?:'stale_window'|'deadline_passed'; value?:unknown; lateReceipt?:{previous:string; state:'accepted'|'failed'; code?:string}};
export type BatchStep = Pick<ToolCall,'id'|'index'|'batchId'|'tool'|'args'|'invalid'> & StepResult;

/** An unresolved command still owns its sequence, regardless of the tool's failure policy. */
export function stopsBatch(step: BatchStep) {
    // Passing after a target becomes invalid would prevent the seat from choosing a new one.
    if (step.state === 'failed' || step.state === 'expired' && step.invalidated && !windowExpired(step))
        return toolPolicy(step.tool).stopOnFailure;
    return !['success','expired','note_pending'].includes(step.state);
}

function mainSteps(steps:BatchStep[]) {
    const actions = steps.filter(step => toolPolicy(step.tool).executor === 'game');
    return actions.some(step => step.state !== 'skipped') ? actions : steps;
}

export function batchExpired(steps:BatchStep[]) {
    const main = mainSteps(steps);
    return main.length > 0 && main.every(step => step.state === 'expired');
}

export function batchOutcome(steps:BatchStep[], t = defaultText) {
    const main = mainSteps(steps);
    if (main.length && main.every(step => step.state === 'expired')) return t('expired');
    return (main.find(stopsBatch) ?? main.find(step => step.state === 'failed') ??
        main.slice().reverse().find(step => step.state === 'success') ?? main.at(-1))?.detail ?? t('idle');
}

/** An authoritative rejection can retire the window before the next paired board arrives. */
export function windowExpired(step: StepResult) {
    return step.state === 'expired' && step.expiry !== undefined;
}

export type ConfirmedAction = WireEvidence & {action:Action; args:Fields};
type BatchEvidence = {version?:string};
export type PendingBatch = {
    completed:BatchStep[]; remaining:ToolCall[]; confirmed?:ConfirmedAction; evidence?:BatchEvidence; priorFailures?:number;
    window:string; offered:Action[]; phase:'ready'|'wire'; decisionKey?:[number,string];
    transportIssue?:string;
    recall?:RecallSearch & {cursor?:RecallCursor; public:string; private:string; version:string; page?:number};
    automatic?:{reason:string; label:string};
};

function skippedStep(call: ToolCall, reason: string, t:Translate): BatchStep {
    const detail = call.invalid ? reason+t('sentenceSeparator')+(call.error ?? t('invalidToolArguments')) : reason;
    return {id:call.id,index:call.index,batchId:call.batchId,tool:call.tool,args:call.args,state:'skipped',detail};
}

function orderCalls(calls:ToolCall[]) {
    return [...calls].sort((a,b) => toolPolicy(a.tool).priority-toolPolicy(b.tool).priority);
}

export function startBatch(window:string, calls:ToolCall[], offered:Action[], evidence?:BatchEvidence): PendingBatch {
    return {window,offered,evidence,phase:'ready',completed:[],remaining:orderCalls(calls)};
}

type Permissions = {live:Action[]; signup?:{standing?:unknown}; passCompleted:boolean; rehosted?:boolean};
type BatchContext = {text?:Translate; window:string | null; replayPending?:boolean; closed?:boolean; permissions:Permissions};
type Advance = {progress:PendingBatch} & ({effect:'done'} | {effect:'wait'} | {effect:'apply'; receipt:StepResult} | {effect:'execute'; call:ToolCall; action:Action});

export function expiredSelection(transportIssue:string | undefined, t:Translate):StepResult {
    return {state:'expired',invalidated:true,detail:t('permissionsChangedChooseFromThe'),transportIssue};
}

/** Freeze what the model could decline. A later offer can deliberately pass a reopened skill. */
export function passScope(batch:PendingBatch, submitted?:ReadonlyMap<string,Fields>) {
    if (batch.automatic) return;
    const scope:PassScope = Object.fromEntries(submitted ?? []);
    // A reopened skill can be accepted again in this batch before the board catches up.
    const latest = new Map(batch.completed.filter(step => step.state === 'success').map(step => [step.tool,step]));
    for (const action of batch.offered) {
        if (action.action !== 'use_skill') continue;
        const step = latest.get(toolName(action));
        scope[actionKey(action)] = step ? {targets:[],...step.args} : null;
    }
    return scope;
}

function permitted(call:ToolCall, batch:PendingBatch, permissions:Permissions, t:Translate): Action | StepResult {
    const original = batch.offered.find(a => toolName(a) === call.tool);
    if (!original) return {state:'failed',detail:t('toolNotOffered')};
    if (toolPolicy(call.tool).executor !== 'game') return original;
    const recovering = permissions.rehosted || batch.transportIssue;
    // Only an originally legal choice can expire on recovery. Targetless tools omit the wire's empty list.
    if (recovering && (original.action === 'game_chat' ? !chatText(call.args.text) : !validSelection(original,{targets:[],...call.args})))
        return {state:'failed',detail:t('invalidToolArguments')};
    if (original.action === 'sheriff_candidacy' && permissions.signup) {
        const standing = permissions.signup.standing;
        if (standing === call.args.standing) return {state:'success',detail:t('candidacyAlreadyConfirmedDoNot')};
        return {state:'skipped',detail:standing === true ? t('candidacyRetained') : standing === false ? t('nonCandidacyRetained') : t('previousCandidacyRetained')};
    }
    // A departure can reopen a skill after its receipt. The old pass must not forfeit that new choice.
    if (original.action === 'pass' && passWouldForfeitSkill(permissions.live,passScope(batch)))
        return expiredSelection(batch.transportIssue,t);
    const live = permissions.live.find(a => toolName(a) === call.tool);
    if (live) return live;
    if (original.action === 'pass' && permissions.passCompleted && !permissions.live.some(a => a.action === 'use_skill'))
        return {state:'success',detail:t('noSkillsLeftNoNeed')};
    if (recovering && !batch.completed.some(step => step.tool === call.tool && step.state === 'success'))
        return expiredSelection(batch.transportIssue,t);
    return {state:'failed',detail:t('alreadyCompletedRateLimitedOr')};
}

/** Apply one receipt before considering the current window. Neither replay nor sorting can change step identity. */
export function advanceBatch(progress:PendingBatch, context:BatchContext, receipt?:StepResult): Advance {
    const t = context.text ?? defaultText;
    const [head,...rest] = progress.remaining;
    if (head && receipt) {
        const {confirmed,recall,...batch} = progress;
        progress = {...batch,phase:'ready',completed:[...batch.completed,{...head,...receipt}],remaining:rest};
    }
    const next = progress.remaining[0];
    if (!next) return {effect:'done',progress};
    const blocker = progress.completed.find(stopsBatch);
    // The board can prove speech consumed its sequence even when its text was never recovered.
    // Only the immediately following handoff is independent of that missing receipt.
    const check = blocker?.protocolCheck;
    const handoff = next.tool === 'end_speak' && blocker === progress.completed.at(-1) &&
        blocker?.tool === 'speak' && blocker.state === 'unconfirmed' && isId(blocker.sequence) &&
        check?.window === progress.window && isId(check?.lastSequence) && BigInt(check.lastSequence) >= BigInt(blocker.sequence);
    if (blocker && !handoff) return {effect:'done',progress:{...progress,remaining:[],
        completed:[...progress.completed,...progress.remaining.map(call => skippedStep(call,t('skippedAfterEarlierFailure'),t))]}};
    if (!toolPolicy(next.tool).allowAfterWindow) {
        if (context.window !== progress.window || context.closed || progress.completed.some(windowExpired)) {
            const interrupted = progress.transportIssue && toolPolicy(next.tool).executor === 'game';
            return {effect:'apply',progress,receipt:{state:'expired',detail:t('actionWindowClosed'),
                ...interrupted && {transportIssue:progress.transportIssue}}};
        }
        if (context.replayPending) return {effect:'wait',progress};
    }
    if (next.invalid) return {effect:'apply',progress,receipt:{state:'failed',detail:next.error ?? t('invalidToolArguments')}};
    const action = permitted(next,progress,context.permissions,t);
    if ('state' in action) return {effect:'apply',progress,receipt:action};
    return {effect:'execute',call:next,progress,action};
}

/** Interpret effects outside the transition. Rehosting supplies the same receipt a live command would return. */
export async function executeBatch(progress:PendingBatch, context:() => BatchContext,
    execute:(call:ToolCall, progress:PendingBatch, action:Action) => Promise<StepResult>, checkpoint:(progress:PendingBatch) => void,
    wait:() => Promise<void>, receipt?:StepResult) {
    for (;;) {
        const next = advanceBatch(progress,context(),receipt);
        progress = next.progress;
        checkpoint(progress);
        if (next.effect === 'done') return progress.completed;
        receipt = undefined;
        if (next.effect === 'apply') receipt = next.receipt;
        else if (next.effect === 'wait') await wait();
        else {
            try { receipt = await execute(next.call,progress,next.action); }
            catch { receipt = {state:'failed',detail:(context().text ?? defaultText)('actionCouldNotBeCompleted')}; }
        }
    }
}

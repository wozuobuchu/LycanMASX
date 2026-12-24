import type { ToolCall } from './providers.ts';
import { isId, type Action, type Fields } from '../protocol/messages.ts';
import type { ProtocolCheck } from '../protocol/actions.ts';
import { toolName } from './action-adapter.ts';
import { type RecallCursor } from './turn.ts';
import { toolPolicy } from './tool-policy.ts';

type WireEvidence = {commandId?:string; sequence?:string; protocolCheck?:ProtocolCheck & {replays:number}};
export type StepResult = WireEvidence & {state:'success'|'expired'|'failed'|'unconfirmed'|'speech_ended'|'skipped'|'note_pending';
    detail:string; nextAction?:string; invalidated?:true; expiry?:'stale_window'|'deadline_passed'; value?:unknown; lateReceipt?:{previous:string; state:'accepted'|'failed'; code?:string}};
export type BatchStep = Pick<ToolCall,'id'|'index'|'batchId'|'tool'|'args'|'invalid'> & StepResult;

/** An unresolved command still owns its sequence, regardless of the tool's failure policy. */
export function stopsBatch(step: BatchStep) {
    if (step.state === 'failed') return toolPolicy(step.tool).stopOnFailure;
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

export function batchOutcome(steps:BatchStep[]) {
    const main = mainSteps(steps);
    if (main.length && main.every(step => step.state === 'expired')) return '已过期';
    return (main.find(stopsBatch) ?? main.find(step => step.state === 'failed') ??
        main.slice().reverse().find(step => step.state === 'success') ?? main.at(-1))?.detail ?? '待机';
}

/** An authoritative rejection can retire the window before the next paired board arrives. */
export function windowExpired(step: StepResult) {
    return step.state === 'expired' && step.expiry !== undefined;
}

export type ConfirmedAction = WireEvidence & {action:Action; args:Fields};
export type BatchEvidence = {version?:string; privateSeq:string; waitBasis:string; deadlineWake?:boolean; lateReply?:boolean};
export type PendingBatch = {
    completed:BatchStep[]; remaining:ToolCall[]; confirmed?:ConfirmedAction; evidence?:BatchEvidence; priorFailures?:number;
    window:string; offered:Action[]; phase:'ready'|'wire'; decisionKey?:[number,string];
    recall?:{query:string; cursor?:RecallCursor; public:string; private:string; version:string};
    automatic?:{reason:string; label:string};
};

export function skippedStep(call: ToolCall, reason: string): BatchStep {
    return {id:call.id,index:call.index,batchId:call.batchId,tool:call.tool,args:call.args,state:'skipped',detail:call.invalid ? reason+'。'+(call.error ?? '工具参数无效') : reason};
}

export function orderCalls(calls:ToolCall[]) {
    return [...calls].sort((a,b) => toolPolicy(a.tool).priority-toolPolicy(b.tool).priority);
}

export function startBatch(window:string, calls:ToolCall[], offered:Action[], evidence?:BatchEvidence): PendingBatch {
    return {window,offered,evidence,phase:'ready',completed:[],remaining:orderCalls(calls)};
}

type Permissions = {live:Action[]; signup?:{standing?:unknown}; passCompleted:boolean};
type BatchContext = {window:string | null; replayPending?:boolean; closed?:boolean; permissions:Permissions};
type Advance = {progress:PendingBatch} & ({effect:'done'} | {effect:'wait'} | {effect:'apply'; receipt:StepResult} | {effect:'execute'; call:ToolCall; action:Action});

function permitted(call:ToolCall, offered:Action[], permissions:Permissions): Action | StepResult {
    const original = offered.find(a => toolName(a) === call.tool);
    if (!original) return {state:'failed',detail:'未提供此工具'};
    if (toolPolicy(call.tool).executor !== 'game') return original;
    if (original.action === 'sheriff_candidacy' && permissions.signup) {
        const standing = permissions.signup.standing;
        if (standing === call.args.standing) return {state:'success',detail:'相同报名选择已确认，无需重复提交'};
        return {state:'skipped',detail:standing === true ? '已保留上警选择' : standing === false ? '已保留不上警选择' : '已保留原报名选择'};
    }
    const live = permissions.live.find(a => toolName(a) === call.tool);
    if (live) return live;
    if (original.action === 'pass' && permissions.passCompleted && !permissions.live.some(a => a.action === 'use_skill'))
        return {state:'success',detail:'已无剩余技能，无需提交放弃'};
    return {state:'failed',detail:'该行动已完成、达到频控或权限已变更'};
}

/** Apply one receipt before considering the current window. Neither replay nor sorting can change step identity. */
export function advanceBatch(progress:PendingBatch, context:BatchContext, receipt?:StepResult): Advance {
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
        completed:[...progress.completed,...progress.remaining.map(call => skippedStep(call,'前项未成功，未执行'))]}};
    if (!toolPolicy(next.tool).allowAfterWindow) {
        if (context.window !== progress.window || context.closed || progress.completed.some(windowExpired))
            return {effect:'apply',progress,receipt:{state:'expired',detail:'原行动窗口已结束'}};
        if (context.replayPending) return {effect:'wait',progress};
    }
    if (next.invalid) return {effect:'apply',progress,receipt:{state:'failed',detail:next.error ?? '工具参数无效'}};
    const action = permitted(next,progress.offered,context.permissions);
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
            catch { receipt = {state:'failed',detail:'无法完成此项行动'}; }
        }
    }
}

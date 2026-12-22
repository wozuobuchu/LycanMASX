import { actionKey, sameStep, type ActionQueue, type StepRef } from '../protocol/actions.ts';
import { isId, object } from '../protocol/messages.ts';
import { restoreBatchIds } from '../storage/batches.ts';
import type { ConfirmedAction, PendingBatch, StepResult } from './batch.ts';
import { hasBatchLimit } from './budget.ts';
import { interruptedStep } from './decision-feedback.ts';
import { restoreListening } from './listening.ts';
import type { ToolCall } from './providers.ts';
import { GameMemory, WindowState, type Recall } from './seat-state.ts';
import { isNote } from './tool-policy.ts';
import { toolName } from './turn.ts';

export function isRecall(value: unknown): value is Recall {
    return object(value) && typeof value.query === 'string' && typeof value.gap === 'boolean' && Array.isArray(value.entries) &&
        (value.snapshots === undefined || Array.isArray(value.snapshots)) &&
        (value.next === undefined || object(value.next) && Object.values(value.next).every(seq => seq === null || isId(seq)));
}

function isPendingBatch(value: unknown): value is PendingBatch {
    const call = (item: unknown) => object(item) && typeof item.batchId === 'string' && typeof item.id === 'string' && Number.isSafeInteger(item.index) &&
        typeof item.tool === 'string' && object(item.args);
    return object(value) && isId(value.window) && Array.isArray(value.offered) && (value.phase === 'ready' || value.phase === 'wire') &&
        Array.isArray(value.completed) && Array.isArray(value.remaining) && (value.remaining.length > 0 || value.completed.length > 0) &&
        value.completed.every(step => call(step) && ['success','expired','failed','unconfirmed','speech_ended','skipped'].includes(step.state)) &&
        (value.priorFailures === undefined || Number.isSafeInteger(value.priorFailures) && Number(value.priorFailures) >= 0) &&
        (value.decisionKey === undefined || Array.isArray(value.decisionKey) && value.decisionKey.length === 2 &&
            Number.isSafeInteger(value.decisionKey[0]) && typeof value.decisionKey[1] === 'string') &&
        (value.evidence === undefined || object(value.evidence) && isId(value.evidence.privateSeq) && typeof value.evidence.waitBasis === 'string' &&
            (value.evidence.version === undefined || isId(value.evidence.version))) &&
        value.remaining.every(call) && (value.confirmed === undefined || object(value.confirmed) &&
            object(value.confirmed.action) && typeof value.confirmed.action.action === 'string' && object(value.confirmed.args) &&
            (value.confirmed.sequence === undefined || isId(value.confirmed.sequence)));
}

function isTail(value:unknown):value is PendingBatch {
    return isPendingBatch(value) && value.remaining.length > 0 && value.remaining.every(call => isNote(call.tool));
}

export function checkpoint(memory:GameMemory, state:WindowState) {
    const pending = memory.notebook.pending;
    const foreground = state.pendingBatch && pending.includes(state.pendingBatch) ? state.pendingBatch : undefined;
    return {
        window:state.id,count:state.attempts,failures:state.failures,signupConfirmed:state.signupConfirmed,
        failureHistory:pending.some(tail => tail.window === state.id) ?
            {base:state.history.base,rounds:[...state.history.rounds]} : undefined,
        toolBatches:state.toolBatches,listening:memory.listening,pendingNotes:pending,
        expiredWindow:state.expired,finishAutomatically:state.finishAutomatically,
        continuation:state.followUpReserved,replacement:state.replacement,recalled:state.recalled,
        waitBasis:state.waitBasis,seenPrivateSeq:state.seenPrivateSeq,
        // Keep one copy of each batch so recovery cannot enqueue the foreground tail a second time.
        pendingBatch:foreground ? undefined : state.pendingBatch, foregroundNote:foreground?.remaining[0].batchId,
        passSequence:state.passSequence,
    };
}

/** Only a new private stream needs to restart detached writes. Window changes keep the live queue. */
export function restoreMemory(key:string, saved:unknown, feedback:unknown) {
    const memory = new GameMemory(key);
    if (object(feedback) && isId(feedback.window)) memory.feedback = { ...feedback, window:feedback.window };
    if (object(saved)) {
        memory.listening = restoreListening(saved.listening);
        if (Array.isArray(saved.pendingNotes)) memory.notebook.restore(saved.pendingNotes.filter(isTail));
    }
    return memory;
}

export function restoreWindow(window:string, saved:unknown, pending:PendingBatch[]):WindowState {
    const state = new WindowState(window);
    if (!object(saved) || !isId(saved.window)) return state;
    const failures = Number.isSafeInteger(saved.failures) && Number(saved.failures) >= 0 ? Number(saved.failures) : 0;
    // Settle an interrupted older batch against its own window, without carrying over its budget.
    if (typeof saved.foregroundNote === 'string')
        state.pendingBatch = pending.find(tail => tail.remaining[0].batchId === saved.foregroundNote);
    else if (isPendingBatch(saved.pendingBatch)) state.pendingBatch = {...saved.pendingBatch};
    if (state.pendingBatch?.window === saved.window) state.pendingBatch.priorFailures = failures;
    if (saved.window !== window || !Number.isSafeInteger(saved.count) || Number(saved.count) < 0) return state;
    state.attempts = Number(saved.count);
    state.expired = saved.expiredWindow === true;
    state.finishAutomatically = saved.finishAutomatically === 'notes' || saved.finishAutomatically === 'wait' ?
        saved.finishAutomatically : false;
    if (object(saved.toolBatches)) state.toolBatches = Object.fromEntries(Object.entries(saved.toolBatches)
        .filter(([group]) => hasBatchLimit(group)).map(([group,ids]) => [group,restoreBatchIds(ids)]));
    state.replacement = saved.replacement === true;
    state.history.base = failures;
    const history = saved.failureHistory;
    if (pending.some(tail => tail.window === window) && object(history) &&
        Number.isSafeInteger(history.base) && Number(history.base) >= 0 && Array.isArray(history.rounds) &&
        history.rounds.every(row => Array.isArray(row) && typeof row[0] === 'string' &&
            ['failed','success','incomplete'].includes(row[1]))) {
        state.history.base = Number(history.base);
        for (const [id,result] of history.rounds) state.history.rounds.set(id,result);
    }
    state.signupConfirmed = saved.signupConfirmed === true;
    if (isId(saved.passSequence)) { state.passSequence = saved.passSequence; state.consumed.set('pass',undefined); }
    if (typeof saved.waitBasis === 'string') state.waitBasis = saved.waitBasis;
    if (isId(saved.seenPrivateSeq)) state.seenPrivateSeq = saved.seenPrivateSeq;
    state.followUpReserved = saved.continuation === true;
    if (isRecall(saved.recalled)) state.recalled = saved.recalled;
    return state;
}

function read(key:string):unknown {
    try { return JSON.parse(sessionStorage.getItem(key) ?? 'null'); }
    catch { return undefined; }
}

function save(key:string, value:unknown) {
    try { sessionStorage.setItem(key,JSON.stringify(value)); } catch { /* Keep the in-memory state. */ }
}

const REQUESTS = 'lycan:host:requests:';
const FEEDBACK = 'lycan:host:batch:';
export const readCheckpoint = (key:string) => read(REQUESTS+key);
export const readFeedback = (key:string) => read(FEEDBACK+key);
export const saveFeedback = (memory:GameMemory) => save(FEEDBACK+memory.key,memory.feedback);
export function saveCheckpoint(memory:GameMemory, state:WindowState) {
    if (memory.key) save(REQUESTS+memory.key,checkpoint(memory,state));
}

function matchesCommand(call: ToolCall, command: ConfirmedAction) {
    if (call.tool !== toolName(command.action)) return false;
    const args = {...call.args};
    if ((command.action.action === 'decision' || command.action.action === 'use_skill') && args.targets === undefined)
        args.targets = [];
    return Object.keys(args).length === Object.keys(command.args).length &&
        Object.entries(args).every(([key,value]) => JSON.stringify(command.args[key]) === JSON.stringify(value));
}

export function ownsSavedWrite(batch:PendingBatch | undefined, write:{window?:string; step?:StepRef}) {
    const first = batch?.remaining[0];
    return !!first?.batchId && write.window === batch?.window && sameStep(write.step,{batchId:first.batchId,index:first.index});
}

/** A command with no matching receipt must never be resubmitted as a new step. */
export function recoverProgress(state:WindowState, detached:ReturnType<ActionQueue['takeRestoredWrite']>) {
    const batch = state.pendingBatch;
    if (!batch) return;
    const write = detached && ownsSavedWrite(batch,detached) ? detached : undefined;
    const first = batch.remaining[0];
    const confirmed = write ? (write.state === 'accepted' ? {...write,commandId:write.id} : undefined) :
        first && batch.confirmed && matchesCommand(first,batch.confirmed) ? batch.confirmed : undefined;
    if (write && batch.window === state.id && (!write.state || write.state === 'unknown' || write.state === 'checking'))
        state.consumed.set(actionKey(write.action),write.step);
    let receipt:StepResult | undefined;
    if (first && (write || confirmed || batch.phase === 'wire')) {
        receipt = {...(confirmed ? {state:'success' as const,detail:'已受理'} : interruptedStep(write?.state,write?.code,first.args)),
            commandId:write?.id ?? confirmed?.commandId,sequence:write?.sequence ?? confirmed?.sequence,
            protocolCheck:write?.protocolCheck ?? confirmed?.protocolCheck};
    }
    const late = write?.lateReceipt && write.step ? {step:write.step,receipt:write.lateReceipt} : undefined;
    return {batch,receipt,confirmed,late};
}

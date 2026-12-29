import { isLanguage, type Language } from '../i18n/index.ts';
import { actionKey, sameStep, type ActionQueue, type State, type StepRef } from '../protocol/actions.ts';
import { isId, object, type Pair } from '../protocol/messages.ts';
import type { GameSession } from '../session/game-session.svelte';
import type { ConfirmedAction, PendingBatch, StepResult } from './batch.ts';
import { actionResult } from './action-result.ts';
import { transportSummaries } from './decision-feedback.ts';
import { restoreDiscussion } from './discussion.ts';
import { restoreListening } from './listening.ts';
import type { ToolCall } from './providers.ts';
import { GameMemory } from './game-memory.ts';
import { WindowState, type Recall } from './seat-state.ts';
import { compactRecallLog, isRecall, restoreRecallLog } from './context/recall-log.ts';
import { isNote } from './tool-policy.ts';
import { toolName } from './action-adapter.ts';

export { isRecall };

/** The same identity owns the checkpoint and the wire receipt, even across windows. */
export function seatKey(session:Pick<GameSession,'endpoint'|'client'>, pair:Pair) {
    return JSON.stringify([session.endpoint,session.client?.credentials?.recordingKey,pair.self.user_id,
        pair.room.room_id,pair.room.game_id,pair.self.private_stream_id]);
}

function isPendingBatch(value: unknown): value is PendingBatch {
    const validIssue = (issue:unknown) => issue === undefined || typeof issue === 'string';
    // An error without its validation flag is an incomplete checkpoint, never an executable call.
    const call = (item: unknown) => object(item) && typeof item.batchId === 'string' && typeof item.id === 'string' && Number.isSafeInteger(item.index) &&
        typeof item.tool === 'string' && object(item.args) &&
        (item.invalid === undefined || item.invalid === true) && (item.error === undefined || item.invalid === true && typeof item.error === 'string');
    return object(value) && isId(value.window) && validIssue(value.transportIssue) && Array.isArray(value.offered) && (value.phase === 'ready' || value.phase === 'wire') &&
        Array.isArray(value.completed) && Array.isArray(value.remaining) && (value.remaining.length > 0 || value.completed.length > 0) &&
        value.completed.every(step => call(step) && validIssue(step.transportIssue) &&
            (step.transportFailure === undefined || step.transportFailure === true) &&
            ['success','expired','failed','unconfirmed','speech_ended','skipped','note_pending'].includes(step.state)) &&
        (value.priorFailures === undefined || Number.isSafeInteger(value.priorFailures) && Number(value.priorFailures) >= 0) &&
        (value.decisionKey === undefined || Array.isArray(value.decisionKey) && value.decisionKey.length === 2 &&
            Number.isSafeInteger(value.decisionKey[0]) && typeof value.decisionKey[1] === 'string') &&
        (value.evidence === undefined || object(value.evidence) &&
            (value.evidence.version === undefined || isId(value.evidence.version))) &&
        value.remaining.every(call) && (value.confirmed === undefined || object(value.confirmed) &&
            object(value.confirmed.action) && typeof value.confirmed.action.action === 'string' && object(value.confirmed.args) && validIssue(value.confirmed.transportIssue) &&
            (value.confirmed.sequence === undefined || isId(value.confirmed.sequence)));
}

function isDetached(value:unknown):value is PendingBatch {
    return isPendingBatch(value) && !value.remaining.length &&
        value.completed.some(step => step.state === 'note_pending' && isNote(step.tool));
}

export function checkpoint(memory:GameMemory, state:WindowState) {
    const pending = memory.notebook.pending;
    return {
        language:memory.language,direction:memory.speech.direction,window:state.id,count:state.attempts,failures:state.failures,signupConfirmed:state.signupConfirmed,
        failureHistory:pending.some(tail => tail.window === state.id) ?
            {base:state.history.base,rounds:[...state.history.rounds]} : undefined,
        listening:memory.listening,discussion:memory.discussion,pendingNotes:pending,
        recentEvents:memory.recentEvents,
        expiredWindow:state.expired,
        continuation:state.followUpReserved,replacement:state.replacement,recalled:state.recalled,recallLog:state.recallLog,
        waitingFor:state.waitingFor,timing:state.timing,reviewed:memory.reviewed,
        transportIssues:memory.feedback?.transportIssues,
        pendingBatch:state.pendingBatch,
        speechOrderKey:state.speechOrderKey && state.consumed.has(state.speechOrderKey) ? state.speechOrderKey : undefined,
        passSequence:state.passSequence,
    };
}

/** Only a new private stream needs to restart detached writes. Window changes keep the live queue. */
export function restoreMemory(key:string, saved:unknown, feedback:unknown,
    {language,speech,window}:{language?:Language; speech?:GameMemory['speech']; window?:string} = {}) {
    const memory = new GameMemory(key,object(saved) && isLanguage(saved.language) ? saved.language : language,speech);
    if (object(saved)) memory.speech.set(saved.direction);
    // Feedback is also saved on dispatch, so it supersedes any older request checkpoint.
    if (object(feedback) && isId(feedback.window)) {
        memory.feedback = {...feedback,window:feedback.window,transportIssues:transportSummaries(feedback.transportIssues)};
    } else if (object(saved) && isId(saved.window)) {
        const transportIssues = transportSummaries(saved.transportIssues);
        if (transportIssues) memory.feedback = {window:saved.window,transportIssues};
    }
    if (object(saved)) {
        memory.restoreEvents(saved.recentEvents);
        // A rehost can skip the live window transition. Same-window recovery restores
        // its own log in restoreWindow and must not promote it to past evidence yet.
        if (window && isId(saved.window) && saved.window !== window)
            memory.rememberWindow(restoreRecallLog(saved.recallLog,0));
        if (object(saved.reviewed)) {
            for (const stream of ['public','private'] as const) {
                const seq = saved.reviewed[stream];
                if (isId(seq)) memory.reviewed[stream] = seq;
            }
        }
        memory.listening = restoreListening(saved.listening);
        memory.discussion = restoreDiscussion(saved.discussion);
        if (Array.isArray(saved.pendingNotes)) memory.notebook.pending.push(...saved.pendingNotes.filter(isDetached));
    }
    return memory;
}

export function restoreWindow(window:string, saved:unknown, pending:PendingBatch[]):WindowState {
    const state = new WindowState(window);
    if (!object(saved) || !isId(saved.window)) return state;
    const failures = Number.isSafeInteger(saved.failures) && Number(saved.failures) >= 0 ? Number(saved.failures) : 0;
    // Settle an interrupted older batch against its own window, without carrying over its budget.
    if (isPendingBatch(saved.pendingBatch)) state.pendingBatch = {...saved.pendingBatch};
    if (state.pendingBatch?.window === saved.window) state.pendingBatch.priorFailures = failures;
    if (saved.window !== window || !Number.isSafeInteger(saved.count) || Number(saved.count) < 0) return state;
    state.attempts = Number(saved.count);
    state.expired = saved.expiredWindow === true;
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
    // The order may outlive its wire checkpoint. A second rehost must not send it again.
    if (typeof saved.speechOrderKey === 'string' && saved.speechOrderKey.startsWith('decision/') &&
        isId(saved.speechOrderKey.slice('decision/'.length))) {
        state.speechOrderKey = saved.speechOrderKey;
        state.consumed.set(saved.speechOrderKey,undefined);
    }
    if (isId(saved.passSequence)) { state.passSequence = saved.passSequence; state.consumed.set('pass',undefined); }
    if (Array.isArray(saved.waitingFor) && saved.waitingFor.every(key => typeof key === 'string')) state.waitingFor = saved.waitingFor;
    state.followUpReserved = saved.continuation === true;
    if (isRecall(saved.recalled)) state.recalled = saved.recalled;
    state.recallLog = restoreRecallLog(saved.recallLog,state.attempts);
    if (object(saved.timing)) {
        const {count,lastMs,totalMs} = saved.timing;
        if (typeof count === 'number' && Number.isSafeInteger(count) && count > 0 && count <= state.attempts &&
            typeof lastMs === 'number' && Number.isFinite(lastMs) && lastMs >= 0 &&
            typeof totalMs === 'number' && Number.isFinite(totalMs) && totalMs >= lastMs)
            state.timing = {count,lastMs,totalMs};
    }
    return state;
}

function read(key:string):unknown {
    try { return JSON.parse(sessionStorage.getItem(key) ?? 'null'); }
    catch { return undefined; }
}

// The same recall can appear in a pending wire batch, a detached note and its feedback.
// Drop only the large result, preserving step identity, command arguments and all receipts.
function withoutRecallValues(this:unknown, key:string, value:unknown) {
    if (key === 'value' && object(this) && this.tool === 'recall' && this.state === 'success') return;
    return value;
}

function cursorOnly(page?:Recall) {
    if (!page) return;
    const omittedCount = page.omittedCount ?? page.entries.length + (page.snapshots?.length ?? 0);
    return omittedCount ? {...page,entries:[],snapshots:undefined,gap:true,omittedCount} : page;
}

function save(key:string, value:unknown, compact = false) {
    try { sessionStorage.setItem(key,JSON.stringify(value,compact ? withoutRecallValues : undefined)); return true; }
    catch { return false; }
}

const REQUESTS = 'lycan:host:requests:';
const FEEDBACK = 'lycan:host:batch:';
export const readCheckpoint = (key:string) => read(REQUESTS+key);
export const readFeedback = (key:string) => read(FEEDBACK+key);
export function saveFeedback(memory:GameMemory) {
    const key = FEEDBACK+memory.key;
    if (!save(key,memory.feedback)) save(key,memory.feedback,true);
}
export function saveCheckpoint(memory:GameMemory, state:WindowState) {
    if (!memory.key) return;
    const key = REQUESTS+memory.key, data = checkpoint(memory,state);
    if (save(key,data)) return;
    // A quota failure must not freeze the budget or wire receipt at a previous revision.
    if (data.recentEvents) {
        data.recentEvents = undefined;
        if (save(key,data)) return;
    }
    const recallLog = compactRecallLog(data.recallLog);
    if (data.recallLog.evidence && save(key,{...data,recallLog})) return;
    const reduced = {...data,recalled:cursorOnly(data.recalled),recallLog};
    if (save(key,reduced,true)) return;
    const core = {...reduced,recallLog:{calls:[],incomplete:true}};
    if (core.recalled && recallLog.calls.length && save(key,core,true)) return;
    save(key,{...core,recalled:undefined},true);
}

function matchesCommand(call: ToolCall, command: ConfirmedAction) {
    if (call.invalid || call.tool !== toolName(command.action)) return false;
    // moveArgs supplies an empty list on the wire for tools whose offer omits targets.
    const args = {...call.args};
    if ((command.action.action === 'decision' || command.action.action === 'use_skill') && args.targets === undefined)
        args.targets = [];
    return Object.keys(args).length === Object.keys(command.args).length &&
        Object.entries(args).every(([key,value]) => JSON.stringify(command.args[key]) === JSON.stringify(value));
}

type SavedWrite = {window?:string; step?:StepRef; id?:string; state?:State} & Partial<Pick<ConfirmedAction,'action'|'args'|'sequence'>>;
export function ownsSavedWrite(batch:PendingBatch | undefined, write:SavedWrite) {
    const first = batch?.remaining[0];
    if (!first?.batchId || first.invalid || write.window !== batch?.window || !sameStep(write.step,{batchId:first.batchId,index:first.index})) return false;
    const confirmed = batch?.confirmed;
    if (confirmed && matchesCommand(first,confirmed)) {
        // A pending queue record cannot reopen a confirmed step. Only a matching success can fill legacy gaps.
        if (write.state !== 'accepted' ||
            confirmed.commandId !== undefined && write.id !== confirmed.commandId ||
            confirmed.sequence !== undefined && write.sequence !== confirmed.sequence) return false;
    }
    const {action,args} = write;
    // Legacy receipt references can omit the payload. Never attach a different command to this step.
    if (args === undefined) return action === undefined || toolName(action) === first.tool;
    return !!action && object(args) && matchesCommand(first,{action,args});
}

/** A command with no matching receipt must never be resubmitted as a new step. */
export function recoverProgress(state:WindowState, detached:ReturnType<ActionQueue['takeRestoredWrite']>, t?:import('../i18n/index.ts').Translate) {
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
        receipt = actionResult(write ?? (confirmed && {...confirmed,id:confirmed.commandId,state:'accepted'}),first.args,t);
        if (batch.transportIssue && !receipt.transportIssue && (receipt.state === 'unconfirmed' || receipt.state === 'expired'))
            receipt.transportIssue = batch.transportIssue;
    }
    const late = write?.lateReceipt && write.step ? {step:write.step,receipt:write.lateReceipt} : undefined;
    return {batch,receipt,confirmed,late};
}

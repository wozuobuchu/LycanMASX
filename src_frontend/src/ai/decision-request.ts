import { localId, type Action } from '../protocol/messages.ts';
import { TOOL_BATCH_LIMIT } from '../storage/batches.ts';
import { isPrivateChat, sameOptions } from './action-menu.ts';
import { discussionAt } from './discussion.ts';
import { decisionBasis } from './context/basis.ts';
import { startBatch } from './batch.ts';
import { canDispatch, MAX_WINDOW_REQUESTS, RETRY_CUTOFF_MS, type RequestBudget } from './budget.ts';
import { mergeFeedback } from './decision-feedback.ts';
import { saveCheckpoint, saveFeedback } from './decision-recovery.ts';
import type { DecisionRunner } from './decision-runner.ts';
import type { ModelConfig } from './providers.ts';
import { requestMove } from './scheduler.ts';
import { toolPolicy } from './tool-policy.ts';
import { actionsFor, toolName } from './action-adapter.ts';
import { evidenceWaters, hasBackfill, historyAtDecision } from '../protocol/history.ts';
import { PROMPT_VERSION } from './prompt/system.ts';
import { observation } from './turn.ts';

export type RequestOptions = {
    config:ModelConfig; menu:Action[]; permit:RequestBudget; passive:boolean;
    dispatchReserve:number;
    count:(delta:number) => void;
};

/** Freeze this seat's evidence, recheck it at dispatch and checkpoint any received batch before yielding. */
export async function requestDecision(runner:DecisionRunner, options:RequestOptions) {
    const {session:s, window:state, memory, pair, offered, controller, deadline, active, currentTurn} = runner;
    const {config, menu, permit, passive, dispatchReserve, count} = options;
    const window = state.id, client = s.client!, rows = s.history, listening = memory.listening;
    const privateDiscussion = offered.some(a => a.channel === 'faction' || a.channel === 'collaboration');
    const basis = decisionBasis(pair,rows), includedCorrections = memory.feedback?.corrections;
    const started = performance.now();
    const budget = () => canDispatch(state.budget(!!memory.listening),deadline()-performance.now());
    const save = (reserved = state.followUpReserved) => {
        state.followUpReserved = reserved;
        saveCheckpoint(memory,state);
    };
    const dispatchable = () => {
        if (!active() || !budget() || s.queue?.hasPending || includedCorrections !== memory.feedback?.corrections) return false;
        // The feed replaces paired snapshots and the session replaces its raw history on every merge.
        // A changed snapshot must revalidate all options, including targets, even at the same window.
        if (s.pair === pair && s.history === rows) return true;
        return decisionBasis(s.pair!,s.history) === basis && (s.history === rows || !hasBackfill(rows,s.history));
    };
    runner.status('queued');
    if (!dispatchable()) return;
    let history = rows;
    if (!state.followUpReserved && (!rows.length || client.recordingGap)) {
        try {
            const archived = await runner.withArchiveTime(() => client.history(pair),dispatchable,dispatchReserve);
            if (archived) history = historyAtDecision(pair,rows,archived);
        } catch { /* Use delivered events. */ }
    }
    let input: string | null = null;
    let queuedMs: number | undefined;
    const hasFollowUpSlot = state.attempts+1 < MAX_WINDOW_REQUESTS;
    const delivered = evidenceWaters(history);
    if (!dispatchable()) return;
    const result = await requestMove({...config,kind:'decision'},deadline,controller.signal,remainingMs => {
        if (!dispatchable()) return null;
        const offeredGroups = offered.map(a => toolPolicy(toolName(a)).batchGroup).filter(group => group !== null);
        const groups = new Set([...offeredGroups,...Object.keys(state.toolBatches),'recall']);
        const batchesRemaining: Record<string,number | null> = Object.fromEntries([...groups].map(group =>
            [group,TOOL_BATCH_LIMIT - (state.toolBatches[group]?.length ?? 0)]));
        batchesRemaining.notes = memory.notebook.offer(menu,window,!passive || hasFollowUpSlot);
        if (passive || privateDiscussion && hasFollowUpSlot) menu.push({action:'wait'});
        if (history.length && batchesRemaining.recall && hasFollowUpSlot) menu.push({action:'recall'});
        const last = state.recalled;
        input = observation({
            language:config.language, pair, actions:menu, rows:history, remaining:remainingMs, gap:s.gap || !!s.recoveryError || !!last?.gap,
            recall:last?.query ?? '', page:last, feedback:memory.feedback, previous:memory.reviewed,
            notes:memory.notebook.notes, noteStatus:memory.notebook.status, batchesRemaining,
        });
        return input;
    },() => {
        if (!dispatchable()) return false;
        const previousWater = memory.reviewed;
        const previousDiscussion = memory.discussion;
        const waitingFor = state.waitingFor;
        state.waitingFor = undefined;
        const reserved = state.followUpReserved;
        const replacing = state.replacement;
        state.replacement = false;
        runner.requestStarted = true;
        state.attempts++; count(1); memory.reviewed = delivered; runner.status('thinking');
        // A handoff may cancel the Worker after fetch but before its acknowledgement.
        // Reserve the evidence with the request slot and refund both on confirmed expiry.
        const now = performance.timeOrigin + performance.now();
        if (listening) memory.listening = {...listening,pending:false,lastSent:now};
        if (privateDiscussion) memory.discussion = discussionAt(pair,history,now,previousDiscussion,menu.filter(isPrivateChat).map(toolName));
        save(false);
        queuedMs = performance.now()-started;
        return () => {
            count(-1);
            if (controller.signal.aborted) return;
            state.replacement = replacing;
            memory.listening = listening;
            memory.discussion = previousDiscussion;
            state.waitingFor = waitingFor;
            state.attempts--; memory.reviewed = previousWater; runner.requestStarted = false;
            save(reserved);
        };
    },permit,() => {
        if (!controller.signal.aborted && (listening || privateDiscussion)) {
            const now = performance.timeOrigin + performance.now();
            if (listening && memory.listening) memory.listening.lastSent = now;
            if (privateDiscussion && memory.discussion) memory.discussion.sentAt = now;
            save();
        }
        // A queued or cancelled request never delivered its prompt. A newer correction needs its own delivery.
        const feedback = memory.feedback;
        if (includedCorrections?.length && feedback?.corrections) {
            memory.feedback = mergeFeedback(feedback,feedback,feedback.corrections.filter(step => !includedCorrections.includes(step)));
            saveFeedback(memory);
        }
    });
    // A queued job can time out before the scheduler asks for a model input.
    if (result === null || (input === null && (result.ok || result.reason !== 'timeout'))) return;
    const elapsedMs = performance.now()-started;
    const batchId = localId();
    const entry = {batchId,requestPurpose:permit.purpose,seat:pair.self.current_game!.seat,version:pair.room.version,window,publicSeq:delivered.public,privateSeq:delivered.private,
        language:config.language,model:config.model,provider:config.provider,reasoningEffort:config.reasoningEffort,promptVersion:PROMPT_VERSION,input,
        queuedMs:queuedMs ?? elapsedMs,elapsedMs,result};
    if (!result.ok) return {entry,error:result,beforeDispatch:queuedMs === undefined};
    // A received reply belongs to this seat even if the next paired snapshot changes the window.
    const evidence = {version:pair.room.version,lateReply:deadline()-performance.now() <= RETRY_CUTOFF_MS};
    const batch = startBatch(window,result.calls.map(call => ({...call,batchId})),menu,evidence);
    // A rehost and the original writer must settle the same recording even if both finish.
    batch.decisionKey = [Date.now(),batchId];
    runner.executing = true;
    runner.checkpoint(batch);
    if (s.historyPending) await runner.waitForReplay();
    // Chat can continue during inference. Reconsider only a new or changed game action;
    // the executor still validates each selected step against the latest permissions and targets.
    if (currentTurn() && !sameOptions(offered,actionsFor(s.pair!)) &&
        canDispatch({...state.budget(!!memory.listening),purpose:'replacement'},deadline()-performance.now())) {
        state.replacement = true;
        save(false);
        if (!batch.remaining.some(call => toolPolicy(call.tool).allowAfterWindow)) {
            state.pendingBatch = undefined;
            save();
            return {entry,replaced:true};
        }
        return {batch,entry,replaced:true};
    }
    return {batch,entry,replaced:false};
}

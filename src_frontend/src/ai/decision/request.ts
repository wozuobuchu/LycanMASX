import { localId, type Action, type Pair } from '../../protocol/messages.ts';
import { isPrivateChat } from '../action-menu.ts';
import { discussionAt } from '../discussion.ts';
import { decisionBasis } from '../context/basis.ts';
import { canDispatch, MAX_WINDOW_REQUESTS, SUBMISSION_MS, type RequestBudget } from '../budget.ts';
import { acknowledgeFeedback } from '../decision-feedback.ts';
import { saveCheckpoint, saveFeedback } from '../decision-recovery.ts';
import type { ModelConfig, ToolCall } from '../providers.ts';
import { requestMove } from './scheduler.ts';
import { toolName } from '../action-adapter.ts';
import { actionKey } from '../../protocol/actions/rules.ts';
import { evidenceWaters, hasBackfill, historyAtDecision } from '../../protocol/history.ts';
import { PROMPT_VERSION } from '../prompt/system.ts';
import { modelInput, type OfferedAction } from '../prompt/options.ts';
import { observation } from '../turn.ts';
import type { GameSession } from '../../session/game-session.svelte';
import type { GameMemory } from '../game-memory.ts';
import type { WindowState } from '../seat-state.ts';

type DecisionSource = {
    session:Pick<GameSession,'client'|'history'|'pair'|'deliveryIssue'|'queue'|'gap'|'recoveryError'>;
    window:WindowState; memory:GameMemory; pair:Pair; offered:Action[];
    controller:Pick<AbortController,'signal'>;
    deadline:() => number; active:() => boolean; ownsGame:(live:Pair) => boolean;
    status:(phase:'queued'|'thinking') => void;
    authorization:(started:boolean) => void;
    withArchiveTime<T>(work:() => Promise<T>, active:() => boolean):Promise<T | undefined>;
};

export type DecisionReply = {
    window:string; menu:Action[]; calls:ToolCall[]; batchId:string;
    version:string; receivedAt:number;
};

export type RequestOptions = {
    config:ModelConfig; menu:Action[]; permit:RequestBudget; passive:boolean;
    count:(delta:number) => void;
};

/** Only the original, authorized evidence may be charged. Transfer a reply synchronously before yielding. */
export async function requestModel<T>(source:DecisionSource, options:RequestOptions, accept:(reply:DecisionReply) => T) {
    const {session:s, window:state, memory, pair, offered, controller, deadline, active} = source;
    const {config, menu, permit, passive, count} = options;
    const window = state.id, client = s.client!, rows = s.history, listening = memory.listening;
    const privateDiscussion = offered.some(a => a.channel === 'faction' || a.channel === 'collaboration');
    const basis = decisionBasis(pair,rows), includedCorrections = memory.feedback?.corrections;
    const includedIssues = memory.feedback?.transportIssues;
    const started = performance.now();
    const budget = () => canDispatch(state.budget(),deadline()-performance.now());
    const save = (reserved = state.followUpReserved) => {
        state.followUpReserved = reserved;
        saveCheckpoint(memory,state);
    };
    const dispatchable = () => {
        if (!active() || !budget() || s.deliveryIssue || s.queue?.hasPending ||
            includedCorrections !== memory.feedback?.corrections || includedIssues !== memory.feedback?.transportIssues) return false;
        // The feed replaces paired snapshots and the session replaces its raw history on every merge.
        // A changed snapshot must revalidate all options, including targets, even at the same window.
        if (s.pair === pair && s.history === rows) return true;
        return decisionBasis(s.pair!,s.history) === basis && (s.history === rows || !hasBackfill(rows,s.history));
    };
    source.status('queued');
    if (!dispatchable()) return;
    let history = rows;
    if (!state.followUpReserved && (!rows.length || client.recordingGap)) {
        try {
            const archived = await source.withArchiveTime(() => client.history(pair),dispatchable);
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
        if (!passive || hasFollowUpSlot) memory.notebook.offer(menu);
        if (passive || privateDiscussion && hasFollowUpSlot) menu.push({action:'wait'});
        if (history.length && hasFollowUpSlot) menu.push({action:'recall'});
        // A local preference accompanies a real decision. It must never wake the seat.
        const direction = memory.speech.offer(pair);
        if (direction) menu.push(direction);
        const last = state.recalled;
        // A note or lookup batch can replace feedback before the first public echo arrives.
        const speak = menu.find(a => a.action === 'game_chat' && a.channel === 'game');
        input = observation({
            language:config.language, pair, actions:menu, rows:history, remaining:remainingMs, gap:s.gap || !!s.recoveryError || !!last?.gap,
            recall:last?.query ?? '', page:last, feedback:memory.feedback, previous:memory.reviewed,
            publicSpeechAccepted:speak && s.queue?.acceptedInWindow(pair,actionKey(speak)),
            ...memory.promptMemory(),
            recallLog:state.recallLog, timing:state.timing, passive, requestsRemaining:MAX_WINDOW_REQUESTS - state.attempts - 1,
            windowRemainingMs:remainingMs+SUBMISSION_MS, firstRequest:permit.purpose === 'first',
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
        source.authorization(true);
        state.attempts++; count(1); memory.reviewed = delivered; source.status('thinking');
        // A handoff may cancel the Worker after fetch but before its acknowledgement.
        // Reserve the evidence with the request slot and refund both on confirmed expiry.
        const now = performance.timeOrigin + performance.now();
        if (listening) memory.listening = {...listening,pending:false,lastSent:now};
        if (privateDiscussion) memory.discussion = discussionAt(pair,history,now,previousDiscussion,menu.filter(isPrivateChat).map(toolName));
        save(false);
        return () => {
            count(-1);
            if (controller.signal.aborted) return;
            state.replacement = replacing;
            memory.listening = listening;
            memory.discussion = previousDiscussion;
            state.waitingFor = waitingFor;
            state.attempts--; memory.reviewed = previousWater; source.authorization(false);
            save(reserved);
        };
    },permit,sentAt => {
        // Worker and page clocks share an epoch, but their time origins differ.
        queuedMs = Math.max(0,Math.min(performance.now()-started,sentAt-(performance.timeOrigin+started)));
        if (!controller.signal.aborted && (listening || privateDiscussion)) {
            if (listening && memory.listening) memory.listening.lastSent = sentAt;
            if (privateDiscussion && memory.discussion) memory.discussion.sentAt = sentAt;
            save();
        }
        // A queued or cancelled request never delivered its prompt. A newer correction needs its own delivery.
        const feedback = memory.feedback;
        if (feedback && (includedCorrections?.length || includedIssues?.length)) {
            memory.feedback = acknowledgeFeedback(feedback,includedCorrections,includedIssues);
            saveFeedback(memory);
            if (!controller.signal.aborted) save();
        }
    });
    // A queued job can time out before the scheduler asks for a model input.
    if (result === null || (input === null && (result.ok || result.reason !== 'timeout'))) return;
    const elapsedMs = performance.now()-started;
    const batchId = localId();
    const view = input === null ? null : JSON.parse(input) as {options:OfferedAction[]};
    const entry = {batchId,requestPurpose:permit.purpose,seat:pair.self.current_game!.seat,version:pair.room.version,window,publicSeq:delivered.public,privateSeq:delivered.private,
        language:config.language,model:config.model,provider:config.provider,reasoningEffort:config.reasoningEffort,promptVersion:PROMPT_VERSION,
        input:view && modelInput(view), toolOffers:view?.options,
        queuedMs:queuedMs ?? elapsedMs,elapsedMs,result};
    // Measure once, before checkpointing the batch or recording the failure.
    const sameWindow = !s.pair || s.pair.room.window_id === window && source.ownsGame(s.pair);
    if (sameWindow && queuedMs !== undefined && !controller.signal.aborted && (result.ok || result.reason === 'timeout')) {
        const lastMs = Math.max(0,elapsedMs-queuedMs);
        state.timing = {lastMs,totalMs:(state.timing?.totalMs ?? 0)+lastMs,count:(state.timing?.count ?? 0)+1};
    }
    if (!result.ok) return {entry,error:result,beforeDispatch:queuedMs === undefined};
    const batch = accept({window,menu,batchId,calls:result.calls,version:pair.room.version,receivedAt:Date.now()});
    return {entry,batch};
}

import type { Action, Pair } from '../../protocol/messages.ts';
import type { GameSession } from '../../session/game-session.svelte';
import { actionsFor } from '../action-adapter.ts';
import { actionMenu, forcedDecline, isPrivateChat, sameOptions } from '../action-menu.ts';
import { ARCHIVE_RESERVE_MS, canDispatch, exhausted, MAX_WINDOW_REQUESTS, type RequestBudget } from '../budget.ts';
import type { recoverProgress } from '../decision-recovery.ts';
import type { GameMemory } from '../game-memory.ts';
import type { WindowState } from '../seat-state.ts';
import { speechOrder } from '../speech-direction.ts';
import { wakeDelay } from '../wake.ts';

type Connection = Pick<GameSession,'online'|'retryScheduled'|'connecting'|'deliveryIssue'|'pendingRoom'|'historyPending'|'bound'|'pair'>;

/** Delivery and the seat's current work are independent. An offline seat may still be thinking. */
export function deliveryState(s:Connection) {
    if (!s.online) return s.retryScheduled || s.connecting ? 'disconnected' : 'stopped';
    if (s.deliveryIssue) return 'backoff';
    if (s.pendingRoom || s.historyPending || s.bound !== null && !s.pair) return 'syncing';
    return 'ready';
}

type Inference = {requestStarted:boolean; resumingRequest:boolean; offered:Action[]};

function finishWithoutInference(menu:Action[]) {
    // Decline only exhausted offers. Other decisions in the window still need their own answers.
    const declines = menu.filter(forcedDecline);
    if (declines.length) return {kind:'automatic',reason:'noTargets',menu:declines} as const;
    if (menu.length && menu.every(a => a.action === 'end_speech' || a.action === 'pass'))
        return {kind:'automatic',reason:'handoff',menu} as const;
}

/** Rebuild an unsent prompt without spending a replacement. Keep the original clock on reconnect. */
export function reviewRequest(request:Inference, pair:Pair,
    session:Pick<GameSession,'deadline'|'historyPending'|'history'|'queue'>, memory:GameMemory, state:WindowState, now:number) {
    const remaining = (session.deadline ?? 0) - now;
    if (!request.resumingRequest && !session.historyPending && !session.queue?.hasPending && !state.pendingBatch &&
        remaining > 0 && finishWithoutInference(actionMenu(pair,session,memory,state))) return 'rebuild';
    if (request.requestStarted) return 'refresh';
    if (!canDispatch(state.budget(),remaining))
        return session.deadline !== null && remaining <= 0 ? 'refresh' : 'cancel';
    return session.historyPending || sameOptions(request.offered,actionsFor(pair)) ? 'refresh' : 'rebuild';
}

type Progress = ReturnType<typeof recoverProgress>;
export type AutomaticReason = 'order'|'profile'|'disabled'|'failures'|'requests'|'handoff'|'noTargets';
export type SeatWork =
    | {kind:'resume'; restored:NonNullable<Progress>; passive:boolean}
    | {kind:'request'; menu:Action[]; passive:boolean; permit:RequestBudget};
type NextStep = SeatWork
    | {kind:'stop'|'idle'}
    | {kind:'wait'; phase:'waiting'|'loading_notes'; delay?:number}
    | {kind:'automatic'; reason:AutomaticReason; menu:Action[]};

type ScheduleInput = {
    pair:Pair; session:Pick<GameSession,'history'|'queue'>; memory:GameMemory; state:WindowState;
    restored:Progress; wrongVersion:boolean; disabled:boolean; remainingMs:number; now:number;
};

/** Called after reconciling the queue. Never reserve a model slot or arm a timer here. */
export function nextStep(input:ScheduleInput):NextStep {
    const {pair,session,memory,state,restored,wrongVersion,disabled,remainingMs,now} = input;
    const board = pair.room.current_game!;
    if (!restored && state.expired) return {kind:'stop'};
    let menu = actionMenu(pair,session,memory,state);
    const passive = (board.speaker != null && board.speaker !== pair.self.current_game!.seat) || menu.every(isPrivateChat);
    // Even an expired window or a disabled model can have a receipt and local work to settle.
    if (restored) return {kind:'resume',restored,passive};
    if (board.phase === 'speech_order') {
        const order = speechOrder(pair,menu);
        return order ? {kind:'automatic',reason:'order',menu:[order]} : {kind:'stop'};
    }
    const permit = state.budget();
    const reason = wrongVersion ? 'profile' : disabled ? 'disabled' : exhausted(permit);
    if (reason) return {kind:'automatic',reason,menu};
    if (!menu.length) return {kind:'idle'};
    // A private message alone cannot leave another fetch for a ballot or invitation at the hard cap.
    if (!passive && permit.count === MAX_WINDOW_REQUESTS-1) menu = menu.filter(a => !isPrivateChat(a));
    const finish = finishWithoutInference(menu);
    if (finish) return finish;
    if (!canDispatch(permit,remainingMs)) return {kind:'stop'};
    const delay = wakeDelay(pair,session.history,menu,memory,state,now);
    if (delay !== 0) return {kind:'wait',phase:'waiting',
        delay:delay !== undefined && canDispatch(permit,remainingMs-delay) ? delay : undefined};
    if (!memory.notebook.busy && memory.notebook.loading && remainingMs > ARCHIVE_RESERVE_MS)
        return {kind:'wait',phase:'loading_notes',delay:remainingMs-ARCHIVE_RESERVE_MS};
    return {kind:'request',menu,passive,permit};
}

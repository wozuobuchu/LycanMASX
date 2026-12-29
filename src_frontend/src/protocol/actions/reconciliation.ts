import type { HistoryEntry } from '../history.ts';
import type { Pair } from '../messages.ts';
import { inspectAction, sameGame, sameWindow, sequenceUnused, signupEvidence } from './evidence.ts';
import { actionKey, allowed, isLastSequence } from './rules.ts';
import type { Intent, ReceiptState } from './types.ts';

type Policy = {
    hosted:boolean;
    managed:boolean;
    historyPending:boolean;
    awaitingReceipt:boolean;
    restoring:boolean;
};
type Outcome = {state:ReceiptState; code?:string};
type Verification =
    | {kind:'result'} & Outcome
    | {kind:'consumed'; recoverChat:boolean}
    | {kind:'wait_sequence'|'wait_echo'|'send'|'replay'|'duplicate'};
type Observation =
    | {kind:'expired'} & Outcome
    | {kind:'observed'; state:ReceiptState}
    | {kind:'wait_echo'|'first_send'|'verify'}
    | {kind:'pending'; consumed:boolean; next?:'handoff'|'close_chat'|'close_decision'|'accepted'|'signup_closed'};

function canHandOffSpeech(intent:Intent, pair:Pair, hosted:boolean) {
    return hosted && intent.action.action === 'game_chat' && intent.action.channel === 'game' &&
        sameWindow(intent,pair) && pair.self.actions.some(action => action.action === 'end_speech');
}

function waitingForEcho(intent:Intent, consumed:boolean, policy:Policy) {
    return policy.managed && policy.historyPending && consumed && intent.action.action === 'game_chat';
}

/** A probe timing out proves failure only after explicit rejection of every send and an unused sequence. */
export function deadlineResult(intent:Intent, pair:Pair|null|undefined, rejected:boolean, missing:boolean):Outcome {
    if (rejected && pair?.self.current_game && sameWindow(intent,pair) &&
        sequenceUnused(intent,pair.self.current_game.last_sequence) && !missing)
        return {state:'failed',code:'deadline_passed'};
    return {state:'unknown',code:'verification_closed'};
}

/** Active verification and restore may authorize a send only after checking the original seat and window. */
export function verificationPlan(intent:Intent, pair:Pair, history:() => HistoryEntry[], policy:Policy):Verification {
    if (!sameGame(intent,pair)) return {kind:'result',state:'failed',code:'stale_window'};
    if (intent.action.action !== 'spectator_chat' && sameWindow(intent,pair) &&
        !isLastSequence(pair.self.current_game?.last_sequence)) return {kind:'wait_sequence'};
    const signup = policy.hosted && signupEvidence(intent,pair);
    if (signup) return {kind:'result',state:signup};
    const {inWindow,consumed,unused,observed} = inspectAction(intent,pair,history());
    // Observer messages have no command sequence. Identical text cannot identify the send.
    if (intent.action.action === 'spectator_chat') return {kind:'result',state:'unknown',code:'unconfirmed'};
    if (observed) return {kind:'result',state:observed};
    // A reconnected seat has already restored its recording. Only an ongoing replay can add an old echo.
    if (policy.managed && !inWindow) {
        if (waitingForEcho(intent,consumed,policy)) return {kind:'wait_echo'};
        if (unused || intent.awaitingSequence) return {kind:'result',state:'failed',code:'stale_window'};
        return {kind:'result',state:'unknown',code:'verification_closed'};
    }
    if (consumed) {
        const handoff = intent.independentHandoff && !policy.restoring && canHandOffSpeech(intent,pair,policy.hosted);
        return {kind:'consumed',recoverChat:intent.action.action === 'game_chat' && !handoff};
    }
    if (!inWindow || !pair.room.running) return {kind:'result',state:'failed',code:'stale_window'};
    if (policy.awaitingReceipt || intent.noReplay) return {kind:'result',state:'unknown',code:'unconfirmed'};
    if (!allowed(pair,intent.action,intent.args)) return {kind:'result',state:'failed',code:'wrong_phase'};
    if (intent.awaitingSequence) return {kind:'send'};
    if (!unused) return {kind:'result',state:'unknown',code:'unconfirmed'};
    if (policy.managed && intent.duplicate) return {kind:'duplicate'};
    return {kind:'replay'};
}

/** Pushes may settle a write during a probe. Only an idle, unresolved write may start another check. */
export function observationPlan(intent:Intent, pair:Pair, history:() => HistoryEntry[],
    policy:Policy & {active:boolean; detached:boolean; finishSpeechAtLimit:boolean}):Observation|undefined {
    if (!pair.self.current_game && !(policy.managed && !sameWindow(intent,pair))) return;
    const {inGame,inWindow,consumed,unused,observed} = inspectAction(intent,pair,history());
    if (!inWindow) {
        if (!observed && waitingForEcho(intent,consumed,policy)) return {kind:'wait_echo'};
        // A rehost may still be reading the original echo from the seat's recording.
        if (!policy.managed && !observed && inGame && consumed && intent.action.action === 'game_chat' &&
            policy.restoring && policy.detached) return;
        if (observed) return {kind:'expired',state:observed};
        if (policy.managed && intent.transportIssue && (unused || intent.awaitingSequence))
            return {kind:'expired',state:'failed',code:'stale_window'};
        return {kind:'expired',state:'unknown',code:'verification_closed'};
    }
    if (!isLastSequence(pair.self.current_game?.last_sequence)) return;
    if (intent.awaitingSequence && !policy.active) return {kind:'first_send'};
    if (observed) return {kind:'observed',state:observed};
    if (consumed && (policy.finishSpeechAtLimit || intent.independentHandoff || intent.result === 'unknown') &&
        canHandOffSpeech(intent,pair,policy.hosted)) return {kind:'pending',consumed,next:'handoff'};
    const signup = policy.hosted && signupEvidence(intent,pair);
    if (signup) return {kind:'pending',consumed,next:signup};
    if (!policy.active) {
        if (policy.hosted && consumed && intent.action.action === 'game_chat' && intent.action.channel !== 'game')
            return {kind:'pending',consumed,next:'close_chat'};
        // Some decisions publish no submitted targets. A retired ID cannot accept another answer.
        if (consumed && intent.action.action === 'decision' && !pair.self.actions.some(a => actionKey(a) === intent.key))
            return {kind:'pending',consumed,next:'close_decision'};
        if (!policy.awaitingReceipt && !intent.noReplay && unused) return {kind:'verify'};
    }
    return {kind:'pending',consumed};
}

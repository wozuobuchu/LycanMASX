import { compareSeq, isId, type Fields, type Hand, type Pair } from '../messages.ts';
import type { HistoryEntry } from '../history.ts';
import type { Intent, ReceiptState } from './types.ts';
import { allowed, isLastSequence, matchesSubmission, sequenceConsumed } from './rules.ts';

export function sameGame(intent: Intent, pair: Pair) {
    return intent.room === pair.room.room_id && intent.game === pair.room.game_id && intent.stream === pair.self.private_stream_id;
}
export function sameWindow(intent: Intent, pair: Pair) {
    return sameGame(intent,pair) && intent.window === pair.room.window_id && intent.running === pair.room.running;
}
export function sequenceUnused(intent: Intent, last: unknown) {
    // An earlier acknowledged write may reach the board after this intent was sent.
    if (!isId(intent.sequence) || !isLastSequence(last) || !isLastSequence(intent.before)) return false;
    if (last === null) return intent.before === null;
    const seen = BigInt(last);
    return seen < BigInt(intent.sequence) && (intent.before === null || seen >= BigInt(intent.before));
}
function matchesSelection(intent: Intent, row: Fields) {
    return Object.entries(intent.args).every(([key,value]) =>
        (key === 'targets' && row.action === 'decision' && !(key in row) && Array.isArray(value) && value.length === 0)
        || JSON.stringify(row[key]) === JSON.stringify(value));
}

// The seat's append-only knowledge survives a decision or interrupt closing its own window.
function confirmedChoice(intent: Intent, hand: Hand) {
    const {action,args,knowledgeBefore:before,window} = intent;
    if (before === undefined || !Number.isSafeInteger(before) || before < 0 || !isId(window)) return false;
    return hand.knowledge?.some((row,index) => {
        if (index < before || row.window_id !== window || row.automatic) return false;
        if (row.kind === 'decision_choice')
            return action.action === 'decision' && isId(action.decision_id) && row.decision_id === action.decision_id &&
                row.skill_instance_id === action.skill_instance_id && row.skill === action.skill &&
                row.choice !== 'timeout' && matchesSelection(intent,row);
        if (row.kind !== 'skill_choice' || !isId(action.skill_instance_id) ||
            row.skill_instance_id !== action.skill_instance_id || row.skill !== action.skill) return false;
        if (action.action === 'use_skill') return matchesSelection(intent,row);
        // Activating a skill in a personal decision records the instance and optional direction instead of the decision ID.
        return action.action === 'decision' && (args.choice === 'accept' || args.choice === 'clockwise' || args.choice === 'counterclockwise') &&
            row.direction === (args.choice === 'accept' ? undefined : args.choice) &&
            JSON.stringify(row.targets) === JSON.stringify(args.targets);
    });
}

function observedAction(intent: Intent, pair: Pair, hand: Hand, consumed: boolean): ReceiptState | undefined {
    // Only outstanding voters are offered a ballot. A departed target can no longer satisfy it,
    // even when the board has yet to consume the old sequence or its receipt is still in flight.
    if (intent.action.action === 'vote' && typeof intent.args.target === 'number') {
        const candidates = pair.self.actions.find(a => a.action === 'vote')?.candidates;
        if (candidates?.length && !candidates.includes(intent.args.target) && !hand.submitted.some(row => row.action === 'vote'))
            return 'vote_reopened';
    }
    // A lost write never advances last_sequence. Only a newer board can retire an unused sequence.
    const unusedOnNewBoard = !consumed && isId(intent.sentVersion) && BigInt(pair.room.version) > BigInt(intent.sentVersion) &&
        sequenceUnused(intent,hand.last_sequence);
    if (intent.action.action === 'use_skill' && pair.room.current_game?.phase === 'night_actions' &&
        (consumed || unusedOnNewBoard) && !allowed(pair,intent.action,intent.args) &&
        !hand.submitted.some(row => row.action === 'use_skill' && row.skill_instance_id === intent.action.skill_instance_id))
        return 'skill_reopened';
    // Losing one private channel or invitation must not hold up independent actions in this window.
    if (unusedOnNewBoard && !allowed(pair,intent.action,intent.args)) {
        if (intent.action.action === 'game_chat' && intent.action.channel !== 'game') return 'action_invalidated';
        if (intent.action.action === 'decision' && !hand.submitted.some(row =>
            row.action === 'decision' && row.decision_id === intent.action.decision_id)) return 'action_invalidated';
    }
    if (!consumed || intent.action.action === 'game_chat') return;
    if (hand.submitted?.some(row => matchesSubmission(intent.action,row) && matchesSelection(intent,row))) return 'accepted';
}

export function matchesChat(intent: Intent, pair: Pair, rows: HistoryEntry[]) {
    const stream = intent.action.channel === 'game' ? 'public' : 'private';
    const water = intent.water;
    if (water === undefined) return false;
    const matches = new Set<string>();
    for (const row of rows) {
        const event = row.event;
        if (row.stream === stream && event.event === 'chat' && event.sender === pair.self.user_id &&
            event.window_id === intent.window && event.text === intent.args.text && event.channel === intent.action.channel &&
            event.decision_id === intent.action.decision_id && compareSeq(event.seq,water) > 0) {
            matches.add(event.seq);
            if (matches.size >= (intent.echoCount ?? 1)) return true;
        }
    }
    return false;
}

export function signupEvidence(intent: Intent, pair: Pair) {
    if (intent.action.action !== 'sheriff_candidacy' || !sameWindow(intent,pair) ||
        pair.room.current_game?.phase !== 'sheriff_signup') return;
    const hand = pair.self.current_game;
    if (!hand || !isLastSequence(hand.last_sequence)) return;
    const row = hand.submitted?.find(item => item.action === 'sheriff_candidacy');
    if (!row) return;
    // An older host's saved amendment must not overwrite an existing declaration.
    return sequenceConsumed(intent.sequence,hand.last_sequence) && matchesSelection(intent,row)
        ? 'accepted' : 'signup_closed';
}

/** Evidence is shared by live observation and verification. Only the caller decides to retry or wait. */
export function inspectAction(intent:Intent, pair:Pair, rows:HistoryEntry[]) {
    const hand = pair.self.current_game ?? pair.self.last_result;
    const last = hand?.last_sequence;
    const inGame = sameGame(intent,pair);
    const inWindow = sameWindow(intent,pair);
    const consumed = inGame && sequenceConsumed(intent.sequence,last);
    // A missing private result is not evidence that this seat never acted.
    const unused = inGame && sequenceUnused(intent,last);
    let observed:ReceiptState | undefined;
    if (inGame && isLastSequence(last) && intent.action.action === 'game_chat' && matchesChat(intent,pair,rows)) observed = 'accepted';
    else if (consumed && hand && confirmedChoice(intent,hand)) observed = 'accepted';
    else if (inWindow && hand && isLastSequence(last) && intent.action.action !== 'spectator_chat') observed = observedAction(intent,pair,hand,consumed);
    else if (!inWindow && consumed && intent.action.action === 'end_speech') observed = 'speech_ended';
    return {inGame,inWindow,consumed,unused,observed};
}

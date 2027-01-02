import { isSpeechSkill } from '../protocol/actions.ts';
import { compareSeq, isId, object, type Pair } from '../protocol/messages.ts';
import type { HistoryEntry } from '../protocol/history.ts';
import { LISTEN_COOLDOWN_MS } from './budget.ts';

// The window budget resets at each handoff. These fields belong to the whole listening stretch.
export type Listening = {round:string; basis:string; through:string; pending:boolean; lastSent?:number};

export function restoreListening(value: unknown): Listening | undefined {
    if (object(value) && typeof value.round === 'string' && typeof value.basis === 'string' && isId(value.through) &&
        typeof value.pending === 'boolean' && (value.lastSent === undefined || typeof value.lastSent === 'number' && Number.isFinite(value.lastSent)))
        return {round:value.round,basis:value.basis,through:value.through,pending:value.pending,lastSent:value.lastSent};
}

function publicEvidence(pair: Pair) {
    const board = pair.room.current_game!;
    const seats = (items: (number|null)[] = []) => [...items].sort((a,b) => (a ?? -1)-(b ?? -1));
    const permissions = pair.self.actions.filter(a => isSpeechSkill(a,board.phase)).map(a =>
        JSON.stringify([a.skill,a.min_targets,a.max_targets,seats(a.candidates)])).sort();
    const withdraw = pair.self.actions.some(a => a.action === 'sheriff_candidacy' && a.standing?.includes(false));
    // Reveals and deaths are also delivered as events. Count each once from the paired board.
    const roster = board.participants.map(p => [p.seat,p.alive,p.role]).sort();
    return JSON.stringify([roster,seats(board.candidates),seats(board.vote?.candidates),permissions,withdraw]);
}

/** Merge new speech and board changes without treating the speaker or window id as evidence. */
export function observeListening(pair: Pair, rows: HistoryEntry[], previous?: Listening): Listening | undefined {
    const board = pair.room.current_game!, seat = pair.self.current_game!.seat;
    if (board.speaker == null || board.speaker === seat ||
        !['sheriff_speech','day_speech','tie_speech'].includes(board.phase)) return;
    const round = JSON.stringify([board.day,board.night,board.phase,board.vote?.kind,board.vote?.round]);
    if (previous?.round !== round) previous = undefined;
    const basis = publicEvidence(pair);
    let heard = false;
    const resuming = !!previous;
    let inRound = resuming;
    let through = previous?.through;
    // A single publication can span several speakers, including our own turn while offline.
    for (const {stream,event,live} of rows) {
        if (stream !== 'public' || (through !== undefined && compareSeq(event.seq,through) <= 0)) continue;
        through = event.seq;
        if (event.event === 'window_opened') {
            inRound = event.phase === board.phase && event.day === board.day && event.night === board.night && event.speaker !== seat;
            if (!inRound) { previous = undefined; heard = false; }
            continue;
        }
        // On first entry archived lines are context. On reconnect the saved cursor identifies missed speech.
        if ((!resuming && !live) || (!inRound && event.window_id !== pair.room.window_id)) continue;
        if (event.event === 'chat' && event.channel === 'game' && event.sender !== pair.self.user_id && event.seat !== seat)
            heard = true;
    }
    if (previous && previous.through === through && previous.basis === basis) return previous;
    const pending = heard || previous !== undefined && (previous.pending || previous.basis !== basis);
    return {round,basis,through:through ?? pair.room.public_seq,pending,lastSent:previous?.lastSent};
}

/** Zero means dispatch now. With no evidence there is no timer to arm. */
export function listeningDelay(state: Listening, now: number) {
    if (state.pending) return messageDelay(state.lastSent,now);
}

export function messageDelay(sentAt:number | undefined, now:number) {
    return sentAt === undefined ? 0 : Math.max(0,sentAt + LISTEN_COOLDOWN_MS - now);
}

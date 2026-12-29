import type { Fields, Pair } from '../../protocol/messages.ts';
import type { HistoryEntry, Waters } from '../../protocol/history.ts';
import { actionsFor } from '../action-adapter.ts';
import { fields, handFields, publicTable } from './visibility.ts';

export function relevantChat(pair: Pair, event: Fields) {
    if (event.event !== 'chat' || event.sender === pair.self.user_id) return false;
    if (event.channel === 'collaboration') return pair.self.actions.some(a=>a.channel === event.channel && a.decision_id === event.decision_id);
    return event.channel === 'faction' && event.window_id === pair.room.window_id && event.seat !== pair.self.current_game?.seat;
}

export function decisionBasis(pair: Pair, rows: HistoryEntry[]) {
    const board=pair.room.current_game!;
    const water: Waters = {};
    for (const {stream,event} of rows) {
        if (event.event === 'member_joined' || event.event === 'host_changed') continue;
        if ((event.event === 'member_left' || event.event === 'member_kicked') &&
            !board.participants.some(p => p.user_id === event.user_id)) continue;
        if (event.event === 'chat' && event.channel !== 'game' && event.channel !== 'faction' && !relevantChat(pair,event)) continue;
        water[stream] = event.seq;
    }
    return JSON.stringify([actionsFor(pair),pair.self.chat,fields(pair.self.current_game!,handFields),publicTable(board),board.participants,
        board.day,board.night,board.phase,board.night_step,board.configuration,water]);
}

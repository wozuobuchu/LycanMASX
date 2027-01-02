import type { Pair } from '../protocol/messages.ts';

/** Explain a private response without inferring or exposing the originating skill instance. */
export function skillDecision(phase:string | undefined) {
    switch (phase) {
        case 'duel_pursuit':
            return {title:'duelPursuit', hint:'duelChoice', accept:'continueDuel', reject:'sheathe'} as const;
        case 'induced_explosion':
            return {title:'inducedExplosion', hint:'explosionChoice', accept:'detonate', reject:'reject'} as const;
        case 'dream_execution':
            return {title:'dreamExecution', hint:'dreamChoice', accept:'executeDream', reject:'spareDream'} as const;
    }
}

/** Multiple executions in one night have separate reports. Never fall back to another window. */
export function dreamReport(pair:Pair) {
    if (pair.room.current_game?.phase !== 'dream_execution') return;
    return pair.self.current_game?.knowledge?.find(row => row.kind === 'dream_activity' &&
        row.window_id === pair.room.window_id && typeof row.acted === 'boolean' && typeof row.target === 'number');
}

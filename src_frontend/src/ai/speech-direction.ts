import { isId, type Action, type Pair } from '../protocol/messages.ts';

export const directions = ['clockwise', 'counterclockwise'] as const;
export type SpeechDirection = typeof directions[number];

/** Owned by the hosted player, even across games. A checkpoint can only supply a known value. */
export class SpeechPreference {
    private value: SpeechDirection = 'clockwise';
    get direction() { return this.value; }

    set(direction:unknown) {
        if (direction !== 'clockwise' && direction !== 'counterclockwise') return false;
        this.value = direction;
        return true;
    }

    offer(pair:Pair):Action | undefined {
        const board = pair.room.current_game;
        if (board?.configuration.rules.sheriff === true && board.phase !== 'speech_order')
            return {action:'set_speech_direction',direction:this.value};
    }
}

/** Patrol also accepts directions. Only the sheriff's dedicated order window uses the preset. */
export function speechOrder(pair:Pair, menu:Action[]) {
    const board = pair.room.current_game;
    if (board?.phase !== 'speech_order' || board.configuration.rules.sheriff !== true ||
        board.sheriff == null || board.sheriff !== pair.self.current_game?.seat) return;
    return menu.find(action => action.action === 'decision' && isId(action.decision_id));
}

import { speechSkills } from '../../data/catalog.ts';
import { bytes, isId, type Action, type Fields, type Pair } from '../messages.ts';

export const actionKey = (a: Action) => [a.action,a.skill_instance_id,a.decision_id,a.channel].filter(v => v !== undefined).join('/');
// A null entry is a skill the seat meant to decline. A selection can still appear on a lagging board.
export type PassScope = Record<string,Fields | null>;
export function passWouldForfeitSkill(actions:Action[], scope?:PassScope) {
    return !!scope && actions.some(action => {
        if (action.action !== 'use_skill') return false;
        const selection = scope[actionKey(action)];
        return selection !== null && (!selection || !validSelection(action,selection));
    });
}

export const canInterruptSpeech = (a: Action) => a.action === 'use_skill' && speechSkills.has(a.skill ?? '');
function validSeats(value: unknown, seats: (number | null)[] = [], min = 0, max = 0) {
    return Array.isArray(value) && value.length >= min && value.length <= max && new Set(value).size === value.length
        && value.every(seat => typeof seat === 'number' && seats.includes(seat));
}
export function allowed(pair: Pair, a: Action, args: Fields) {
    const live = pair.self.actions.find(item => actionKey(item) === actionKey(a));
    if (!live) return false;
    if (a.action === 'spectator_chat' || a.action === 'game_chat') return pair.self.chat[a.channel ?? 'spectator'] === 'write';
    return validSelection(live,args);
}

/** Check a selection against one offer. The live snapshot still determines whether it may be submitted. */
export function validSelection(live: Action, args: Fields) {
    switch (live.action) {
        case 'sheriff_candidacy': return typeof args.standing === 'boolean' && live.standing?.includes(args.standing);
        case 'vote': return (args.target === null || typeof args.target === 'number') && live.candidates?.includes(args.target);
        case 'decision':
            if (typeof args.choice !== 'string' || !live.choices?.includes(args.choice)) return false;
            if (args.choice === 'reject') return validSeats(args.targets);
            return validSeats(args.targets, live.candidates, live.min_targets, live.max_targets);
        case 'use_skill':
            return validSeats(args.targets, live.candidates, live.min_targets, live.max_targets)
                && (!live.selected_skills || live.selected_skills.includes(String(args.selected_skill)))
                && (!live.helper_count || validSeats(args.helpers, live.helpers, live.helper_count, live.helper_count));
        default: return true;
    }
}
export function chatText(text: unknown, maxPoints = 500, maxBytes = 2048) {
    return typeof text === 'string' && /[^ \t\n\r]/.test(text) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
        && [...text].length <= maxPoints && bytes(text) <= maxBytes;
}

/** Only an explicit null indicates that the seat has never submitted a command. */
export function isLastSequence(value:unknown):value is string | null {
    return value === null || isId(value);
}

export function sequenceConsumed(sequence: string | undefined, last: string | null | undefined) {
    return isId(sequence) && isId(last) && BigInt(last) >= BigInt(sequence);
}

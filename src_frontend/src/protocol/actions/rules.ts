import { speechSkills } from '../../data/catalog.ts';
import { bytes, type Action, type Fields, type Pair } from '../messages.ts';

export const actionKey = (a: Action) => [a.action,a.skill_instance_id,a.decision_id,a.channel].filter(v => v !== undefined).join('/');
export const canInterruptSpeech = (a: Action) => a.action === 'use_skill' && speechSkills.has(a.skill ?? '');
function validSeats(value: unknown, seats: (number | null)[] = [], min = 0, max = 0) {
    return Array.isArray(value) && value.length >= min && value.length <= max && new Set(value).size === value.length
        && value.every(seat => typeof seat === 'number' && seats.includes(seat));
}
export function allowed(pair: Pair, a: Action, args: Fields) {
    const live = pair.self.actions.find(item => actionKey(item) === actionKey(a));
    if (!live) return false;
    switch (a.action) {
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
        case 'spectator_chat': case 'game_chat': return pair.self.chat[a.channel ?? 'spectator'] === 'write';
        default: return true;
    }
}
export function chatText(text: unknown, maxPoints = 500, maxBytes = 2048) {
    return typeof text === 'string' && /[^ \t\n\r]/.test(text) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
        && [...text].length <= maxPoints && bytes(text) <= maxBytes;
}

export function sequenceConsumed(sequence: string | undefined, last: string | null | undefined) {
    return sequence !== undefined && last != null && BigInt(last) >= BigInt(sequence);
}

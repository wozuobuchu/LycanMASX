import { allowed, chatText } from '../protocol/actions/rules.ts';
import type { Action, Pair, Fields } from '../protocol/messages.ts';

const playActions = new Set(['game_chat','end_speech','use_skill','pass','vote','sheriff_candidacy','decision']);

export function turnScope(pair: Pair) {
    return JSON.stringify([pair.self.user_id,pair.room.room_id,pair.room.game_id,pair.self.private_stream_id,pair.room.window_id]);
}
export function actionsFor(pair: Pair): Action[] {
    if (!pair.room.running || !pair.self.current_game) return [];
    return pair.self.actions.filter(a => playActions.has(a.action) && (a.action !== 'game_chat' || pair.self.chat[a.channel ?? ''] === 'write'));
}
export function toolName(a: Action): string {
    switch (a.action) {
        case 'game_chat':
            if (a.channel === 'game') return 'speak';
            if (a.channel === 'faction') return 'faction_chat';
            return 'collaboration_chat_' + a.decision_id;
        case 'end_speech': return 'end_speak';
        case 'use_skill': return 'use_skill_' + a.skill_instance_id;
        case 'decision': return 'reply_' + a.decision_id;
        default: return a.action;
    }
}

export function moveArgs(pair: Pair, action: Action, input: Fields): Fields | null {
    let args: Fields;
    switch (action.action) {
        case 'vote': args = {target:input.target}; break;
        case 'use_skill':
            args = {targets:input.targets ?? []};
            if (action.selected_skills) args.selected_skill = input.selected_skill;
            if (action.helper_count) args.helpers = input.helpers;
            break;
        case 'sheriff_candidacy': args = {standing:input.standing}; break;
        case 'decision': args = {choice:input.choice, targets:input.targets ?? []}; break;
        case 'game_chat':
            if (!chatText(input.text)) return null;
            args = {text:input.text}; break;
        case 'end_speech': case 'pass': args = {}; break;
        default: return null;
    }
    return allowed(pair, action, args) ? args : null;
}

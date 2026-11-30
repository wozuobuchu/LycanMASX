import avatars from '../../assets/table/avatars.svg?no-inline';
import glyphs from '../../assets/table/glyphs.svg?no-inline';
import scenes from '../../assets/table/scenes.svg?no-inline';
import cardBack from '../../assets/card-back.svg?no-inline';
import type { RoleId } from './roles';
import type { SkillId } from './skills';
import { playerAvatarSymbol, type AvatarSymbol } from './avatars';
export type { Avatar } from './avatars';

// Emblems reference the shared symbol sheet mounted alongside the table or guide.
export function roleEmblemHref(role: RoleId) { return '#' + role; }
export { cardBack };

const skillGlyphs = new Set<string>([
    'wolf_attack', 'self_destruct', 'inspect_alignment', 'shoot',
    'duel', 'inspect_role', 'antidote', 'poison', 'protect', 'self_destruct_attack', 'dream', 'charm',
    'fear', 'hunt', 'pure_white_inspection', 'wolf_witch_inspection', 'redirect_to_caster', 'alchemical_mist',
    'awakened_attack', 'amplify', 'weaken', 'light_shelter', 'devour_skill', 'exchange_targets', 'grant_skill',
    'crow_curse', 'choose_idol', 'copy_skill', 'enslave', 'inspect_pair', 'bind_fates', 'cooperative_poison', 'awakened_charm',
    'disrupt_wolves', 'secret_body', 'transfer_claw', 'restart_vote', 'patrol',
    'retaliate_against_voters', 'alchemical_antidote', 'awakened_shoot'
]);
export function skillGlyph(skill: string): Glyph { return skillGlyphs.has(skill) ? skill as SkillId : 'question'; }

export const seatStates = {
    empty: '空座', seated: '已入座', offline: '离线', ready: '已准备', speaking: '发言中', out: '已出局', alive: '存活',
} as const;
export type Glyph = keyof typeof seatStates | SkillId | 'more' | 'gear' | 'confirm' | 'skip' | 'question' | 'signup' | 'withdraw' | 'judge' | 'close' |
    'vote' | 'abstain' | 'day' | 'night' | 'clock' | 'chat' | 'send' | 'hand' | 'deck';
export type Scene = 'waiting' | 'day' | 'night';

export function glyphHref(key: Glyph) { return glyphs + '#' + (key === 'seated' ? 'alive' : key); }
export function avatarHref(key: AvatarSymbol) { return avatars + '#' + key; }
export function playerAvatarHref(userId: string, avatar?: unknown) {
    return avatarHref(playerAvatarSymbol(userId, avatar));
}
export function sceneHref(key: Scene) { return scenes + '#' + key; }

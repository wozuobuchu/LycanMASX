import avatars from '../../assets/table/avatars.svg?no-inline';
import glyphs from '../../assets/table/glyphs.svg?no-inline';
import scenes from '../../assets/table/scenes.svg?no-inline';
import cardBack from '../../assets/card-back.svg?no-inline';
import { type RoleId, type SkillId, skillGlyphs } from './catalog';
import { playerAvatarSymbol, type AvatarSymbol } from './avatars';
export type { Avatar } from './avatars';

// Emblems reference the shared symbol sheet mounted alongside the table or guide.
export function roleEmblemHref(role: RoleId) { return '#' + role; }
export { cardBack };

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

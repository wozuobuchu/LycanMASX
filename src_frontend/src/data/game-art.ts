import { localized } from '../i18n/ui.ts';
import avatars from '../../assets/table/avatars.svg?no-inline';
import glyphs from '../../assets/table/glyphs.svg?no-inline';
import cardBack from '../../assets/card-back.svg?no-inline';
import { type RoleId, type SkillId, skillGlyphs } from './catalog';
import { playerAvatarSymbol, type AvatarSymbol } from './avatars';
export type { Avatar } from './avatars';

// Emblems reference the shared symbol sheet mounted alongside the table or guide.
export function roleEmblemHref(role: RoleId) { return '#' + role; }
export { cardBack };

export function skillGlyph(skill: string): Glyph { return skillGlyphs.has(skill) ? skill as SkillId : 'question'; }

export const seatStates = localized({
    empty:'empty', seated:'seated', offline:'offline', ready:'playerReady', speaking:'speaking', out:'out', alive:'alive',
});
export type Glyph = keyof typeof seatStates | SkillId | 'more' | 'gear' | 'confirm' | 'skip' | 'question' | 'signup' | 'withdraw' | 'judge' | 'close' |
    'vote' | 'abstain' | 'day' | 'night' | 'clock' | 'chat' | 'send' | 'hand' | 'deck';

export function glyphHref(key: Glyph) { return glyphs + '#' + (key === 'seated' ? 'alive' : key); }
export const vacantSeat = avatars + '#vacancy';
export function avatarHref(key: AvatarSymbol) { return avatars + '#' + key; }
export function playerAvatarHref(userId: string, avatar?: unknown) {
    return avatarHref(playerAvatarSymbol(userId, avatar));
}

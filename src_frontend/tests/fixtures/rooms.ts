import { templates, type RoleId, type GameTemplate } from '../../src/data/catalog.ts';
import type { BadgeExplosionMode } from '../../src/data/sheriff-badge.ts';

type Deck = readonly (readonly [RoleId, number])[];

type TemplateRules = { sheriffBadgeExplosion: BadgeExplosionMode; victory?: 'eliminate_group' | 'eliminate_faction'; revealEliminatedRoles?: boolean; sheriff?: boolean };

function defineTemplate(name: string, deck: Deck, rules: TemplateRules) {
    const players = deck.reduce((sum, [, count]) => sum + count, 0);
    return { name, deck, players, rules: { victory: 'eliminate_group', revealEliminatedRoles: false, sheriff: true, witchSelfSave: 'forbidden', ...rules } } as const;
}

// Locally composed preview rooms stay separate from the server's built-in catalog.
export const previewRooms = {
    six_player_open: templates.six_player_open,
    eight_guard: defineTemplate('守卫局', [
        ['werewolf', 2], ['villager', 3], ['seer', 1], ['witch', 1], ['guard', 1],
    ], { sheriffBadgeExplosion: 'single', revealEliminatedRoles: false, sheriff: false }),
    nine_seer_witch_hunter: defineTemplate('预女猎', [
        ['werewolf', 3], ['villager', 3], ['seer', 1], ['witch', 1], ['hunter', 1],
    ], { sheriffBadgeExplosion: 'single', revealEliminatedRoles: false, sheriff: false }),
    standard: templates.standard,
    wolf_king_guard: templates.wolf_king_guard,
    wolf_beauty_knight: templates.wolf_beauty_knight,
    sixteen_dual_wolf_kings: defineTemplate('双狼王局', [
        ['werewolf', 3], ['wolf_king', 1], ['white_wolf_king', 1], ['villager', 6],
        ['seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1], ['fool', 1],
    ], { sheriffBadgeExplosion: 'double' }),
} satisfies Record<string, GameTemplate>;

export type RoomId = keyof typeof previewRooms;

export const roomStatusLabels = { idle: '空闲', playing: '游戏中', unavailable: '不可用' } as const;
export const previewRoomStatuses = {
    six_player_open: 'idle',
    eight_guard: 'idle',
    nine_seer_witch_hunter: 'playing',
    standard: 'playing',
    wolf_king_guard: 'idle',
    wolf_beauty_knight: 'unavailable',
    sixteen_dual_wolf_kings: 'playing',
} as const satisfies Record<RoomId, keyof typeof roomStatusLabels>;

import type { RoleId } from './roles';
import type { BadgeExplosionMode } from './sheriff-badge';

type Deck = readonly (readonly [RoleId, number])[];

type TemplateRules = { sheriffBadgeExplosion: BadgeExplosionMode; victory?: 'eliminate_group' | 'eliminate_faction'; revealEliminatedRoles?: boolean; sheriff?: boolean };

export function defineTemplate(name: string, deck: Deck, rules: TemplateRules) {
    const players = deck.reduce((sum, [, count]) => sum + count, 0);
    return { name, deck, players, rules: { victory: 'eliminate_group', revealEliminatedRoles: false, sheriff: true, ...rules } } as const;
}

// Built-in decks and preview rules follow GAME_LOGIC/templates.
export const templates = {
    six_player_open: defineTemplate('六人明牌场', [
        ['werewolf', 2], ['villager', 2], ['seer', 1], ['hunter', 1],
    ], { sheriffBadgeExplosion: 'single', victory: 'eliminate_faction', revealEliminatedRoles: true, sheriff: false }),
    standard: defineTemplate('标准场', [
        ['werewolf', 4], ['villager', 4], ['seer', 1], ['witch', 1], ['hunter', 1], ['fool', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    wolf_king_guard: defineTemplate('狼王守卫', [
        ['werewolf', 3], ['wolf_king', 1], ['villager', 4], ['seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    white_wolf_king_guard: defineTemplate('白狼王守卫', [
        ['werewolf', 3], ['white_wolf_king', 1], ['villager', 4], ['seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    wolf_king_dream_weaver: defineTemplate('狼王摄梦人', [
        ['werewolf', 3], ['villager', 4], ['wolf_king', 1], ['seer', 1], ['witch', 1], ['hunter', 1], ['dream_weaver', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    wolf_beauty_knight: defineTemplate('狼美人骑士', [
        ['werewolf', 3], ['villager', 4], ['wolf_beauty', 1], ['seer', 1], ['witch', 1], ['knight', 1], ['guard', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    gargoyle_gravekeeper: defineTemplate('石像鬼守墓人', [
        ['werewolf', 3], ['villager', 4], ['gargoyle', 1], ['seer', 1], ['witch', 1], ['hunter', 1], ['gravekeeper', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    dark_knight: defineTemplate('恶夜骑士', [
        ['werewolf', 3], ['villager', 4], ['dark_knight', 1], ['seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    red_moon_demon_hunter: defineTemplate('赤月猎魔人', [
        ['werewolf', 3], ['villager', 4], ['red_moon_apostle', 1], ['seer', 1], ['witch', 1], ['demon_hunter', 1], ['fool', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    nightmare: defineTemplate('噩梦之影', [
        ['werewolf', 3], ['villager', 4], ['nightmare', 1], ['seer', 1], ['witch', 1], ['hunter', 1], ['dream_weaver', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    pure_white_night: defineTemplate('纯白夜影', [
        ['werewolf', 3], ['villager', 4], ['wolf_witch', 1], ['pure_white_maiden', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    eternal_order: defineTemplate('永序之轮', [
        ['werewolf', 3], ['villager', 4], ['time_wolf_consort', 1], ['seer', 1], ['witch', 1], ['guard', 1], ['order_prince', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    mist_raven: defineTemplate('迷雾鸦影', [
        ['werewolf', 3], ['villager', 4], ['raven_claw_wolf', 1], ['seer', 1], ['fool', 1], ['dream_weaver', 1], ['alchemist', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    time_wave: defineTemplate('时波之乱', [
        ['werewolf', 3], ['villager', 4], ['night_mentor', 1], ['seer', 1], ['witch', 1], ['guard', 1], ['day_scholar', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    chasing_sunlight: defineTemplate('猎日逐光', [
        ['werewolf', 3], ['villager', 4], ['sun_devouring_maid', 1], ['seer', 1], ['witch', 1], ['dream_weaver', 1], ['light_count', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    magician: defineTemplate('魔术师板子', [
        ['werewolf', 3], ['villager', 4], ['wolf_king', 1], ['seer', 1], ['witch', 1], ['hunter', 1], ['magician', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    miracle_merchant: defineTemplate('奇迹商人', [
        ['werewolf', 3], ['villager', 4], ['wolf_king', 1], ['seer', 1], ['witch', 1], ['guard', 1], ['miracle_merchant', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    lonely_maiden: defineTemplate('孤独少女', [
        ['werewolf', 4], ['villager', 3], ['seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1], ['lonely_maiden', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    mirror_mystery: defineTemplate('镜隐迷踪', [
        ['werewolf', 3], ['villager', 4], ['awakened_hidden_wolf', 1], ['mirror_maiden', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    awakening_night: defineTemplate('觉醒之夜', [
        ['werewolf', 3], ['villager', 4], ['night_noble', 1], ['seer', 1], ['witch', 1], ['demon_hunter', 1], ['awakened_fool', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    scent_fate: defineTemplate('寻香识命', [
        ['werewolf', 3], ['villager', 4], ['scent_phantom', 1], ['awakened_seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    awakened_wolf_king: defineTemplate('觉醒狼王', [
        ['werewolf', 3], ['villager', 4], ['awakened_wolf_king', 1], ['seer', 1], ['witch', 1], ['dream_weaver', 1], ['miracle_merchant', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    awakened_witch: defineTemplate('觉醒女巫', [
        ['werewolf', 3], ['villager', 4], ['awakened_wolf_king', 1], ['seer', 1], ['awakened_witch', 1], ['hunter', 1], ['guard', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    night_stars: defineTemplate('暗夜星辰', [
        ['werewolf', 3], ['villager', 4], ['awakened_wolf_beauty', 1], ['seer', 1], ['witch', 1], ['guard', 1], ['awakened_hunter', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    animal_dream: defineTemplate('动物梦境', [
        ['werewolf', 3], ['wolf_beauty', 1], ['alpaca', 4], ['white_cat', 1], ['pufferfish', 1], ['bear', 1], ['fox', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    cloud_investigation: defineTemplate('云端探查', [
        ['awakened_hidden_wolf', 1], ['hidden_wolf', 1], ['wolf_beauty', 1], ['seer', 1], ['awakened_seer', 1], ['pure_white_maiden', 1], ['mirror_maiden', 1], ['witch', 1], ['hunter', 1], ['gravekeeper', 1], ['lonely_maiden', 1], ['cursed_fox', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    salon_night: defineTemplate('沙龙之夜', [
        ['werewolf', 1], ['awakened_wolf_beauty', 1], ['sun_devouring_maid', 1], ['time_wolf_consort', 1], ['awakened_seer', 1], ['mirror_maiden', 1], ['witch', 1], ['miracle_merchant', 1], ['dream_weaver', 1], ['cursed_fox', 1], ['demon_hunter', 2],
    ], { sheriffBadgeExplosion: 'double' }),
    twelve_awakened_lonely_maiden: defineTemplate('觉醒孤独少女', [
        ['werewolf', 4], ['villager', 3], ['seer', 1], ['witch', 1], ['dream_weaver', 1], ['hunter', 1], ['awakened_lonely_maiden', 1],
    ], { sheriffBadgeExplosion: 'double' }),
    awakened_lonely_maiden: defineTemplate('10人觉醒孤独少女', [
        ['werewolf', 3], ['villager', 3], ['seer', 1], ['witch', 1], ['dream_weaver', 1], ['awakened_lonely_maiden', 1],
    ], { sheriffBadgeExplosion: 'single', sheriff: false }),
    cursed_fox_crow: defineTemplate('咒狐乌鸦', [
        ['werewolf', 2], ['wolf_king', 1], ['villager', 4], ['seer', 1], ['witch', 1], ['hunter', 1], ['crow', 1], ['cursed_fox', 1],
    ], { sheriffBadgeExplosion: 'single' }),
    ten_knight_white_wolf_king: defineTemplate('10人骑士白狼王', [
        ['seer', 1], ['witch', 1], ['knight', 1], ['fool', 1], ['villager', 3], ['werewolf', 2], ['white_wolf_king', 1],
    ], { sheriffBadgeExplosion: 'single' }),
    ten_miracle_merchant: defineTemplate('10人奇迹商人', [
        ['seer', 1], ['witch', 1], ['miracle_merchant', 1], ['villager', 4], ['werewolf', 2], ['wolf_king', 1],
    ], { sheriffBadgeExplosion: 'single', sheriff: false }),
} as const;

export type TemplateId = keyof typeof templates;
export type GameTemplate = ReturnType<typeof defineTemplate>;

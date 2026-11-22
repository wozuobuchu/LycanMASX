import type { RoleId } from './roles';

type Deck = readonly (readonly [RoleId, number])[];

const defaultRules = { revealEliminatedRoles: false, sheriff: true };

function defineTemplate(name: string, deck: Deck, rules = defaultRules) {
    const players = deck.reduce((sum, [, count]) => sum + count, 0);
    return { name, deck, players, rules } as const;
}

// Built-in decks and the two rules shown in the preview follow GAME_LOGIC/templates.
export const templates = {
    six_player_open: defineTemplate('六人明牌场', [
        ['werewolf', 2], ['villager', 2], ['seer', 1], ['hunter', 1],
    ], { revealEliminatedRoles: true, sheriff: false }),
    standard: defineTemplate('标准场', [
        ['werewolf', 4], ['villager', 4], ['seer', 1], ['witch', 1], ['hunter', 1], ['fool', 1],
    ]),
    wolf_king_guard: defineTemplate('狼王守卫', [
        ['werewolf', 3], ['wolf_king', 1], ['villager', 4], ['seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ]),
    white_wolf_king_guard: defineTemplate('白狼王守卫', [
        ['werewolf', 3], ['white_wolf_king', 1], ['villager', 4], ['seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ]),
    wolf_king_dream_weaver: defineTemplate('狼王摄梦人', [
        ['werewolf', 3], ['villager', 4], ['wolf_king', 1], ['seer', 1], ['witch', 1], ['hunter', 1], ['dream_weaver', 1],
    ]),
    wolf_beauty_knight: defineTemplate('狼美人骑士', [
        ['werewolf', 3], ['villager', 4], ['wolf_beauty', 1], ['seer', 1], ['witch', 1], ['knight', 1], ['guard', 1],
    ]),
    gargoyle_gravekeeper: defineTemplate('石像鬼守墓人', [
        ['werewolf', 3], ['villager', 4], ['gargoyle', 1], ['seer', 1], ['witch', 1], ['hunter', 1], ['gravekeeper', 1],
    ]),
    dark_knight: defineTemplate('恶夜骑士', [
        ['werewolf', 3], ['villager', 4], ['dark_knight', 1], ['seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ]),
    red_moon_demon_hunter: defineTemplate('赤月猎魔人', [
        ['werewolf', 3], ['villager', 4], ['red_moon_apostle', 1], ['seer', 1], ['witch', 1], ['demon_hunter', 1], ['fool', 1],
    ]),
    nightmare: defineTemplate('噩梦之影', [
        ['werewolf', 3], ['villager', 4], ['nightmare', 1], ['seer', 1], ['witch', 1], ['hunter', 1], ['dream_weaver', 1],
    ]),
    pure_white_night: defineTemplate('纯白夜影', [
        ['werewolf', 3], ['villager', 4], ['wolf_witch', 1], ['pure_white_maiden', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ]),
    eternal_order: defineTemplate('永序之轮', [
        ['werewolf', 3], ['villager', 4], ['time_wolf_consort', 1], ['seer', 1], ['witch', 1], ['guard', 1], ['order_prince', 1],
    ]),
    mist_raven: defineTemplate('迷雾鸦影', [
        ['werewolf', 3], ['villager', 4], ['raven_claw_wolf', 1], ['seer', 1], ['fool', 1], ['dream_weaver', 1], ['alchemist', 1],
    ]),
    time_wave: defineTemplate('时波之乱', [
        ['werewolf', 3], ['villager', 4], ['night_mentor', 1], ['seer', 1], ['witch', 1], ['guard', 1], ['day_scholar', 1],
    ]),
    chasing_sunlight: defineTemplate('猎日逐光', [
        ['werewolf', 3], ['villager', 4], ['sun_devouring_maid', 1], ['seer', 1], ['witch', 1], ['dream_weaver', 1], ['light_count', 1],
    ]),
    magician: defineTemplate('魔术师板子', [
        ['werewolf', 3], ['villager', 4], ['wolf_king', 1], ['seer', 1], ['witch', 1], ['hunter', 1], ['magician', 1],
    ]),
    miracle_merchant: defineTemplate('奇迹商人', [
        ['werewolf', 3], ['villager', 4], ['wolf_king', 1], ['seer', 1], ['witch', 1], ['guard', 1], ['miracle_merchant', 1],
    ]),
    lonely_maiden: defineTemplate('孤独少女', [
        ['werewolf', 4], ['villager', 3], ['seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1], ['lonely_maiden', 1],
    ]),
    mirror_mystery: defineTemplate('镜隐迷踪', [
        ['werewolf', 3], ['villager', 4], ['awakened_hidden_wolf', 1], ['mirror_maiden', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ]),
    awakening_night: defineTemplate('觉醒之夜', [
        ['werewolf', 3], ['villager', 4], ['night_noble', 1], ['seer', 1], ['witch', 1], ['demon_hunter', 1], ['awakened_fool', 1],
    ]),
    scent_fate: defineTemplate('寻香识命', [
        ['werewolf', 3], ['villager', 4], ['scent_phantom', 1], ['awakened_seer', 1], ['witch', 1], ['hunter', 1], ['guard', 1],
    ]),
    awakened_wolf_king: defineTemplate('觉醒狼王', [
        ['werewolf', 3], ['villager', 4], ['awakened_wolf_king', 1], ['seer', 1], ['witch', 1], ['dream_weaver', 1], ['miracle_merchant', 1],
    ]),
    awakened_witch: defineTemplate('觉醒女巫', [
        ['werewolf', 3], ['villager', 4], ['awakened_wolf_king', 1], ['seer', 1], ['awakened_witch', 1], ['hunter', 1], ['guard', 1],
    ]),
    night_stars: defineTemplate('暗夜星辰', [
        ['werewolf', 3], ['villager', 4], ['awakened_wolf_beauty', 1], ['seer', 1], ['witch', 1], ['guard', 1], ['awakened_hunter', 1],
    ]),
    animal_dream: defineTemplate('动物梦境', [
        ['werewolf', 3], ['wolf_beauty', 1], ['alpaca', 4], ['white_cat', 1], ['pufferfish', 1], ['bear', 1], ['fox', 1],
    ]),
    cloud_investigation: defineTemplate('云端探查', [
        ['awakened_hidden_wolf', 1], ['hidden_wolf', 1], ['wolf_beauty', 1], ['seer', 1], ['awakened_seer', 1], ['pure_white_maiden', 1], ['mirror_maiden', 1], ['witch', 1], ['hunter', 1], ['gravekeeper', 1], ['lonely_maiden', 1], ['cursed_fox', 1],
    ]),
    salon_night: defineTemplate('沙龙之夜', [
        ['werewolf', 1], ['awakened_wolf_beauty', 1], ['sun_devouring_maid', 1], ['time_wolf_consort', 1], ['awakened_seer', 1], ['mirror_maiden', 1], ['witch', 1], ['miracle_merchant', 1], ['dream_weaver', 1], ['cursed_fox', 1], ['demon_hunter', 2],
    ]),
} as const;

export type TemplateId = keyof typeof templates;
export const previewTemplateId = 'six_player_open' satisfies TemplateId;

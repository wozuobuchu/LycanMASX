import type { RoleId } from '../../data/catalog';

// Art direction is fixed per known role. Never derive these from a seat or a guess.
export const roleTone: Record<RoleId,string> = {
    villager:'#ffe095', werewolf:'#ff92a4', seer:'#c6b0ff', witch:'#ffa4bb', hunter:'#ffc27b',
    fool:'#b6efa9', guard:'#c2ee92', wolf_king:'#fa939c', white_wolf_king:'#ffb1c9', knight:'#96e7ff',
    dream_weaver:'#d7b8ff', gravekeeper:'#a0d0c8', wolf_beauty:'#ffafcb', nightmare:'#cda7ff', gargoyle:'#b5c5dc',
    dark_knight:'#acb4ff', red_moon_apostle:'#ff9595', demon_hunter:'#ffc592', pure_white_maiden:'#b3f4ff',
    wolf_witch:'#ffa0be', order_prince:'#fcdc92', time_wolf_consort:'#ff90aa', alchemist:'#f4c67b',
    raven_claw_wolf:'#c49cf8', day_scholar:'#ffe3aa', night_mentor:'#8cbfff', light_count:'#ffe8a5',
    sun_devouring_maid:'#ffa88a', magician:'#82edff', miracle_merchant:'#bbef8c', lonely_maiden:'#ffacca',
    mirror_maiden:'#9fdcff', awakened_hidden_wolf:'#ff94c1', awakened_fool:'#89ffcc', night_noble:'#b6c8ff',
    awakened_seer:'#e9acff', scent_phantom:'#e1a1f8', awakened_wolf_king:'#ffa990', awakened_witch:'#ff9ee0',
    awakened_hunter:'#ffdb79', awakened_wolf_beauty:'#ff91ae', alpaca:'#ffd2ac', white_cat:'#a7e7ff',
    pufferfish:'#f4d786', bear:'#f4c9a4', fox:'#f99e78', cursed_fox:'#ffb65e', hidden_wolf:'#ff9caa',
    awakened_lonely_maiden:'#ff98c1', crow:'#ffa8bc', awakened_guard:'#9afad1', awakened_knight:'#8deaff',
    awakened_white_wolf_king:'#ffd0e4', awakened_dream_weaver:'#e3b5ff', awakened_gargoyle:'#b4bcff',
};

// Eye positions in the uncropped 2:3 illustrations, used for the navigator and short screens.
export const eyes: Partial<Record<RoleId,[number,number]>> = {
    crow:[51,29], cursed_fox:[45,50], dark_knight:[55,42], dream_weaver:[61,41], fool:[57,37],
    fox:[36,56], gargoyle:[49,52], gravekeeper:[41,53], guard:[48,42], hidden_wolf:[51,36],
    hunter:[44,36], knight:[53,34], lonely_maiden:[55,39], magician:[47,44], miracle_merchant:[50,46],
    mirror_maiden:[46,24], nightmare:[50,59], order_prince:[49,22], seer:[51,24], time_wolf_consort:[54,46], villager:[51,42],
    werewolf:[49,54], white_wolf_king:[55,56], witch:[50,46], wolf_beauty:[52,24], wolf_king:[61,46],
};

// Transparent space above each silhouette as a fraction of the 2:3 source height.
const topMargin: Partial<Record<RoleId,number>> = {
    cursed_fox:.20, dark_knight:.20, dream_weaver:.12, fool:.04, fox:.20, gargoyle:.18, gravekeeper:.20,
    guard:.20, hidden_wolf:.20, hunter:.20, knight:.21,
    lonely_maiden:.20, magician:.20, miracle_merchant:.25, nightmare:.20, order_prince:.02, time_wolf_consort:.20,
    villager:.20, werewolf:.20, white_wolf_king:.20, witch:.13, wolf_king:.20,
};

export function portraitTop(role: RoleId) {
    return topMargin[role.replace(/^awakened_/, '') as RoleId] ?? 0;
}

import { skills, roles, templates } from '../data/catalog.ts';
import { badgeExplosion } from '../data/sheriff-badge.ts';
export const phaseNames: Record<string,string> = {
    preparation:'准备',dealing:'发牌',night_actions:'夜间行动',night_resolution:'夜间结算',sheriff_signup:'上警报名',sheriff_speech:'警上发言',
    sheriff_vote:'警长投票',dawn:'黎明公告',speech_order:'选择发言方向',day_speech:'白天发言',exile_vote:'放逐投票',tie_speech:'平票 PK 发言',
    tie_vote:'PK 重投',death_skill:'死亡技能',last_words:'遗言',badge_transfer:'警徽移交',collaboration:'协作答复',before_exile:'放逐前决策',
    after_vote:'投票后决策',alchemy:'炼金救援',finished:'本局结束',
};
export const nightNames: Record<string,string> = {exchange:'换位',fear:'封锁',devour:'吞噬',redirect:'反射',modifiers:'增幅和削弱',idol:'崇拜',
    copy:'模仿',grant:'授予技能',transfer:'转爪',dream:'摄梦',guard:'守护',bindings:'绑定',mist:'迷雾',wolves:'狼刀',extra_attack:'额外袭击',seer:'查验',hunt:'狩猎',witch:'药剂'};
export const actions: Record<string,string> = {use_skill:'使用技能',decision:'回应决策',vote:'投票',pass:'放弃本窗剩余行动',end_speech:'结束发言',
    sheriff_candidacy:'上警或退水',game_chat:'发言',spectator_chat:'观战发言'};
export const choices: Record<string,string> = {accept:'同意',reject:'放弃',clockwise:'顺时针',counterclockwise:'逆时针'};
export const factions: Record<string,string> = {'1':'好人','2':'狼人','3':'咒狐'};
export const outcomeNames: Record<string,string> = {
    victory:'正常胜负', round_limit_draw:'已达 16 回合，本局平局', administrator_abort:'管理员中止',
    room_closed:'房间关闭', no_participants:'所有参赛者已离开', resource_failure:'服务端结算失败',
};
export const ruleNames: Record<string,string> = {
    victory:'胜利条件', sheriff:'警长', sheriff_badge_explosion:badgeExplosion.name, reveal_eliminated_roles:'出局亮牌', public_ballots:'公开票型',
    first_night_attacks:'首夜狼刀', first_night_charm:'首夜魅惑', witch_self_save:'女巫自救', guard_and_save:'同守同救',
};
const ruleValues: Record<string,string> = {
    ...badgeExplosion.modes,
    eliminate_group:'屠边', eliminate_faction:'屠城', forbidden:'禁止', first_night_only:'仅首夜', allowed:'允许', die:'出局', survive:'存活',
};
export function ruleValueName(value: boolean | string) {
    if (typeof value === 'boolean') return value ? '开启' : '关闭';
    return ruleValues[value] ?? value;
}
function catalogName(catalog: Record<string, {name:string}>, key: unknown) {
    return typeof key === 'string' && Object.hasOwn(catalog, key) ? catalog[key].name : String(key);
}
export const roleName = (role:unknown) => catalogName(roles, role);
export const presetName = (key:string|null) => key === null ? '自定义板' : catalogName(templates, key);
export const skillName = (skill:unknown) => catalogName(skills, skill);
export const seatName = (n:unknown) => n == null ? '无' : n + ' 号';
export const seatList = (v:unknown) => Array.isArray(v) ? v.map(seatName).join('、') || '无' : '无';
export const sourceName = (source:unknown) => ({role:'原生',granted:'受赠',copied:'模仿',template_specific:'板型',borrowed:'借用'}[String(source)] ?? String(source));

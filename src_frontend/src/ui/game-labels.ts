import { skills } from '../data/skills';
import { roles } from '../data/roles';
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
export const roleName = (role:unknown) => roles[role as keyof typeof roles]?.name ?? String(role);
export const skillName = (skill:unknown) => skills[skill as keyof typeof skills]?.name ?? String(skill);
export const seatName = (n:unknown) => n == null ? '无' : n + ' 号';
export const seatList = (v:unknown) => Array.isArray(v) ? v.map(seatName).join('、') || '无' : '无';
export const sourceName = (source:unknown) => ({role:'原生',granted:'受赠',copied:'模仿',template_specific:'板型',borrowed:'借用'}[String(source)] ?? String(source));

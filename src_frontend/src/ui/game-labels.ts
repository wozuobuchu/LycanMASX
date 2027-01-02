import { defaultText, dictionaries, Language, languages } from '../i18n/index.ts';
import { localized, t, uiLanguage } from '../i18n/ui.ts';
import { roles, templates } from './catalog.ts';
export const phaseNamesKeys = {
    preparation:'readyAction',dealing:'dealing',night_actions:'night',night_resolution:'nightResults',sheriff_signup:'signup',sheriff_speech:'campaign',
    sheriff_vote:'election',dawn:'dawn',speech_order:'speakOrder',day_speech:'dayTalk',exile_vote:'exileVote',tie_speech:'tieSpeech',
    tie_vote:'tieVote',death_skill:'deathSkill',last_words:'lastWords',badge_transfer:'passBadge',collaboration:'teamReply',before_exile:'preExile',
    after_vote:'postVote',alchemy:'rescue',finished:'gameOver',duel_pursuit:'duelPursuit',induced_explosion:'inducedExplosion',
    dream_execution:'dreamExecution',
} as const;
export const phaseNames: Record<string,string> = localized(phaseNamesKeys);

export const nightNamesKeys = {exchange:'swap',fear:'block',devour:'devour',redirect:'reflect',modifiers:'modifiers',idol:'idolStep',
    copy:'mimic',grant:'grant',transfer:'claws',dream:'dream',guard:'guard',bindings:'bind',mist:'mist',wolves:'packStep',conversion:'conversion',extra_attack:'extraHit',seer:'check',hunt:'hunt',witch:'potions'} as const;
export const nightNames: Record<string,string> = localized(nightNamesKeys);

export const actionKeys = {use_skill:'useSkill', decision:'respond', vote:'vote', pass:'passActions', end_speech:'endTalk',
    sheriff_candidacy:'runQuit', game_chat:'speakAction', spectator_chat:'spectatorChat'} as const;
export const actions: Record<string,string> = localized(actionKeys);
export const choices: Record<string,string> = localized({accept:'accept', reject:'pass', clockwise:'clockwiseChoice', counterclockwise:'counterclockwise'});
export const factions: Record<string,string> = localized({'1':'village', '2':'wolves', '3':'cursedFox'});
export const outcomeNames: Record<string,string> = localized({
    victory:'victory', round_limit_draw:'drawAfter16Rounds', administrator_abort:'adminStop',
    room_closed:'roomClosed', no_participants:'allPlayersLeft', resource_failure:'serverResultError',
});
export function effortLabel(effort:string, text=t) {
    return effort==='off' || effort==='on' ? text(effort) : effort;
}

const ruleKeys = {
    victory:'winRule', sheriff:'sheriffRole', sheriff_badge_explosion:'badge', reveal_eliminated_roles:'revealOnExit', public_ballots:'showVotes',
    first_night_attacks:'firstKill', first_night_charm:'firstCharm', witch_self_save:'selfSave', guard_and_save:'guardSave',
} as const;
export function ruleName(id:string, language:Language=uiLanguage()) {
    const {messages,badgeExplosion}=dictionaries[language];
    const key=ruleKeys[id as keyof typeof ruleKeys];
    return id==='sheriff_badge_explosion' ? badgeExplosion.name : messages[key];
}
export const ruleNames:Record<string,string> = localized(Object.fromEntries(Object.keys(ruleKeys).map(id=>[id,()=>ruleName(id)])));
const ruleValues = {
    eliminate_group:'group', eliminate_faction:'faction', forbidden:'never', first_night_only:'firstNight', allowed:'allowed', die:'die', survive:'alive',
} as const;
export function ruleValueName(value:boolean|string, language:Language=uiLanguage()) {
    const {messages,badgeExplosion}=dictionaries[language];
    if (typeof value==='boolean') return value ? messages.enabled : messages.disabled;
    if (value==='single' || value==='double') return badgeExplosion.modes[value];
    const key=ruleValues[value as keyof typeof ruleValues];
    return key ? messages[key] : value;
}
function catalogName(catalog: Record<string, {name:string}>, key: unknown) {
    return typeof key === 'string' && Object.hasOwn(catalog, key) ? catalog[key].name : String(key);
}
export const roleName = (role:unknown) => catalogName(roles, role);
export const presetName = (key:string|null) => key === null ? t('custom') : catalogName(templates, key);
export const skillName = (skill:unknown, language=uiLanguage()) => catalogName(dictionaries[language].skillText,skill);
export const skillSamples = (skill:unknown) => languages.map(lang => skillName(skill,lang));
export const seatName = (seat:unknown, text=t) => seat == null ? text('emptyList') : text('seatNumber',{seat});
export const referenceSeat = (seat:unknown) => seatName(seat,defaultText);
export const seatList = (v:unknown, text=t) => Array.isArray(v) && v.length
    ? v.map(seat=>seatName(seat,text)).join(text('listSeparator')) : text('emptyList');
export function voteTitle(kind:unknown, round:unknown, text=t) {
    return text('voteTitle',{kind:text(kind==='sheriff' ? 'sheriffRole' : 'exile'),round:text(round===1 ? 'revote' : 'vote')});
}
export const sourceName = (source:unknown, text=t) => ({role:text('native'),granted:text('giftQuery'),copied:text('mimic'),template_specific:text('deckPreset'),borrowed:text('loan')}[String(source)] ?? String(source));

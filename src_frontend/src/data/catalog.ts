import { defaultText, dictionaries, Language } from '../i18n/index.ts';
import type { BadgeExplosionMode } from './sheriff-badge.ts';
import { roles as roleRules, skills as skillRules, templates as decks, roleKeys, skillKeys, templateKeys } from '../../build/catalog.ts';

export { passiveSkills, speechSkills, randomTargetSkills, skillGlyphs } from '../../build/catalog.ts';
export type RoleId = keyof typeof roleRules;
export type SkillId = keyof typeof skillRules;
export type TemplateId = keyof typeof decks;
// The generator emits contiguous enum values starting at 1. Slot 0 stays invalid.
function catalogIndex<K extends string>(keys:readonly K[]) {
    const id: Record<string,number> = Object.create(null);
    for (const [index,key] of keys.entries()) id[key] = index + 1;
    const byId: readonly (K | undefined)[] = [undefined,...keys];
    const compare = (a:string, b:string) => (id[a] ?? byId.length) - (id[b] ?? byId.length);
    return {keys, byId, id:id as Readonly<Record<K,number>>, compare} as const;
}

export const roleIndex = catalogIndex<RoleId>(roleKeys);
export const skillIndex = catalogIndex<SkillId>(skillKeys);
export const templateIndex = catalogIndex<TemplateId>(templateKeys);

function indexBy<K extends string,T>(keys:readonly K[], make:(key:K)=>T) {
    return Object.fromEntries(keys.map(key=>[key,make(key)])) as Record<K,T>;
}

function localize(language:Language) {
    const {roleText,skillText,presetNames,badgeExplosion,messages} = dictionaries[language];
    const factions:Record<number,string> = {1:messages.village,2:messages.wolves,3:messages.cursedFox};
    const roles = indexBy(roleKeys, id => {
        const {name,brief,summary,play} = roleText[id];
        const {nativeSkills,faction} = roleRules[id];
        return {name,brief,summary,play,nativeSkills,faction:factions[faction]};
    });
    const skills = indexBy(skillKeys, id => {
        const {name,brief,effect} = skillText[id];
        const kind = skillRules[id];
        const trigger = kind === 'passive' ? messages.passiveSkill : kind === 'decision' ? messages.decisionSkill : messages.activeSkill;
        return {name,brief,effect,trigger};
    });
    const templates = indexBy(templateKeys, id => ({...decks[id],name:presetNames[id]}));
    const roleGuides = roleKeys.map(role => {
        const {name,brief,nativeSkills} = roles[role];
        return [role,{name,initialFaction:roleRules[role].faction,brief,nativeSkills}] as const;
    });
    return {roles,skills,templates,badgeExplosion,roleGuides};
}

const catalogs = new Map<Language,ReturnType<typeof localize>>();
export function catalogFor(language:Language) {
    let data = catalogs.get(language);
    if (!data) catalogs.set(language,data = localize(language));
    return data;
}
export const {roles,skills,templates} = catalogFor(Language.Simplified);
export const roleFaction = (id:RoleId) => roleRules[id].faction;

export function orderedDeck(deck: Record<string,number>) {
    return Object.entries(deck).sort(([a],[b]) => roleIndex.compare(a,b));
}

export type GameTemplate = {
    name: string;
    players: number;
    deck: readonly (readonly [RoleId, number])[];
    rules: {
        sheriffBadgeExplosion: BadgeExplosionMode;
        witchSelfSave: 'forbidden' | 'first_night_only' | 'allowed';
        victory: 'eliminate_group' | 'eliminate_faction';
        revealEliminatedRoles: boolean;
        sheriff: boolean;
    };
};

/** Select the victory condition for the private hand and the applied room rules. */
export function victoryObjective(role: RoleId, faction: unknown, hasIdol: boolean, victory: string | boolean, t = defaultText) {
    if (hasIdol) return t('idolGoal');
    if (faction === 3) return t('foxGoal');
    if (faction === 2) return victory === 'eliminate_group' ? t('groupGoal') : t('wolfGoal');
    if (role === 'lonely_maiden') return t('maidenGoal');
    return t('villageGoal');
}

import type { BadgeExplosionMode } from './sheriff-badge.ts';
import { roles, skills, templates, roleKeys, skillKeys, templateKeys } from '../../build/catalog.ts';

export { roles, skills, templates };
export { passiveSkills, speechSkills, randomTargetSkills, skillGlyphs } from '../../build/catalog.ts';
export type RoleId = keyof typeof roles;
export type SkillId = keyof typeof skills;
export type TemplateId = keyof typeof templates;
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

export function orderedDeck(deck: Record<string,number>) {
    return Object.entries(deck).sort(([a],[b]) => roleIndex.compare(a,b));
}

export type GameTemplate = {
    name: string;
    players: number;
    deck: readonly (readonly [RoleId, number])[];
    rules: {
        sheriffBadgeExplosion: BadgeExplosionMode;
        victory: 'eliminate_group' | 'eliminate_faction';
        revealEliminatedRoles: boolean;
        sheriff: boolean;
    };
};

/** Select the victory condition for the private hand and the applied room rules. */
export function victoryObjective(role: RoleId, faction: unknown, hasIdol: boolean, victory: string | boolean) {
    if (hasIdol) return '个人胜负跟随崇拜对象';
    if (role === 'lonely_maiden') return '尚未建立崇拜关系时随好人阵营获胜；建立关系后个人胜负跟随崇拜对象';
    if (faction === 3) return '普通阵营达到胜利条件时保持存活以截取胜利';
    if (faction === 2) return victory === 'eliminate_group' ? '消灭开局存在的全部神职或全部平民' : '消灭全部好人';
    return '消灭全部狼人';
}

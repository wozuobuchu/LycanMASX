import type { BadgeExplosionMode } from './sheriff-badge.ts';
import { roles, skills, templates } from '../../build/catalog.ts';

export { roles, skills, templates };
export { passiveSkills, speechSkills, randomTargetSkills, skillGlyphs } from '../../build/catalog.ts';
export type RoleId = keyof typeof roles;
export type SkillId = keyof typeof skills;
export type TemplateId = keyof typeof templates;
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

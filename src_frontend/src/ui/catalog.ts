import { roles as roleData, skills as skillData, templates as templateData } from '../data/catalog.ts';
import { badgeExplosion as badgeData } from '../data/sheriff-badge.ts';

export type { RoleId, SkillId, TemplateId } from '../data/catalog.ts';
export { passiveSkills, roleIndex, skillIndex, templateIndex, orderedDeck } from '../data/catalog.ts';

// Localize this view by protocol ID. Model prompts and recall keep the canonical vocabulary.
export const { roles, skills, templates, badgeExplosion } = structuredClone({
    roles:roleData, skills:skillData, templates:templateData, badgeExplosion:badgeData,
});

import { catalogFor } from '../data/catalog.ts';
import { uiLanguage } from '../i18n/ui.ts';

export type { RoleId, SkillId, TemplateId } from '../data/catalog.ts';
export { passiveSkills, roleIndex, skillIndex, templateIndex, orderedDeck } from '../data/catalog.ts';

// Keep the UI view separate from immutable model guides, even when the language matches.
const views = new Map<ReturnType<typeof uiLanguage>,ReturnType<typeof catalogFor>>();
function current() {
    const language = uiLanguage();
    let view = views.get(language);
    if (!view) views.set(language,view = structuredClone(catalogFor(language)));
    return view;
}

function localized<K extends 'roles'|'skills'|'templates'|'badgeExplosion'>(section:K) {
    const view = current()[section];
    return Object.defineProperties({},Object.fromEntries(Object.keys(view).map(id =>
        [id,{enumerable:true,get:()=>Reflect.get(current()[section],id)}]))) as typeof view;
}
export const roles = localized('roles');
export const skills = localized('skills');
export const templates = localized('templates');
export const badgeExplosion = localized('badgeExplosion');

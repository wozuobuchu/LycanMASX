import { dictionaries, Language, translator } from '../i18n/index.ts';

export const badgeExplosion = dictionaries[Language.Simplified].badgeExplosion;
export type BadgeExplosionMode = keyof typeof badgeExplosion.modes;

export function electionExplosionRule(mode: string | boolean | undefined, language:Language = Language.Simplified) {
    const t = translator(language);
    const badge = dictionaries[language].badgeExplosion;
    if (mode !== 'single' && mode !== 'double') return t('badgeUnknown', {carry:badge.carry});
    return t('badgeRule', {mode:badge.modes[mode],rule:badge[mode],carry:badge.carry});
}

<script lang="ts">
    import { translator, dictionaries, languages, type Language } from '../i18n/index.ts';
    import { t, uiLanguage } from '../i18n/ui.ts';
    import type { GameTemplate } from '../data/catalog';
    import { ruleValueName } from './game-labels';
    import InfoCells from './InfoCells.svelte';

    let { template }: { template: GameTemplate } = $props();
    function cells(language:Language) {
        const t=translator(language), {badgeExplosion}=dictionaries[language];
        return [
            t('seatCount', {count:template.players}),
            ruleValueName(template.rules.victory,language),
            ...(template.deck.some(([role]) => role === 'cursed_fox') ? [t('foxCanWin')] : []),
            template.rules.revealEliminatedRoles ? t('revealOnExit') : t('hiddenOnExit'),
            template.rules.sheriff ? t('sheriff') : t('noSheriff'),
            badgeExplosion.name + ' ' + badgeExplosion.modes[template.rules.sheriffBadgeExplosion],
            ...(template.deck.some(([role]) => role === 'witch' || role === 'awakened_witch')
                ? [t('selfSave') + ' ' + ruleValueName(template.rules.witchSelfSave,language)] : []),
        ];
    }
    const translations = $derived(languages.map(cells));
    const samples = $derived(translations[0].map((_, i) => translations.map(row => row[i])));
</script>

<InfoCells items={translations[languages.indexOf(uiLanguage())]} {samples} label={t('rules')} emphasizeFirst />

<script lang="ts">
    import { defaultText as base } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { t } from '../i18n/ui.ts';
    import { onMount } from 'svelte';
    import Icon from './Icon.svelte';
    import CatalogList from './CatalogList.svelte';
    import { panels, routeHref, type GuideSection, type Panel, type View } from './route';
    import type { GameSession } from '../session/game-session.svelte';

    let { session, panel, view, section, close }: { session: GameSession; panel: Panel; view: View; section: GuideSection; close: () => void } = $props();
    let closeButton: HTMLButtonElement;
    const helpKeys = ['table', 'ai', 'tools'] as const;
    const help = {
        table: { question: 'howDoIPlay', answer: 'helpPlay' },
        ai: { question: 'howDoIAddOr', answer: 'helpAI' },
        tools: { question: 'howDoIHideTools', answer: 'helpTools' },
    } as const;
    onMount(() => closeButton.focus({ preventScroll: true }));
</script>

<dialog open class={{ archive: panel === 'guide', 'ai-panel': panel === 'ai' }} id="tool-panel" aria-labelledby="panel-title">
    <header class="panel-head">
        <h2 id="panel-title"><Caption value={panels[panel]} sample={panel==='ai' ? base('ai') : base('help')}/><small aria-hidden="true">{{guide:'ARCHIVE',help:'MANUAL',ai:'CONTROL'}[panel]}</small></h2>
        <button class="close" bind:this={closeButton} aria-label={t('closeSidebar')} onclick={close}><Icon name="close" /></button>
    </header>
    {#if panel === 'guide'}
        <nav class="guide-nav framed-tabs" aria-label={t('guideSections')}>
            <a href={routeHref(view, 'guide', 'roles')} aria-current={section === 'roles' ? 'page' : undefined}>{t('roles')}</a>
            <a href={routeHref(view, 'guide', 'templates')} aria-current={section === 'templates' ? 'page' : undefined}>{t('presets')}</a>
        </nav>
    {/if}
    {#key section}
        <div class="panel-body">
            {#if panel === 'help'}
                <CatalogList kind="help" keys={helpKeys} sampleOf={key=>base(help[key].question)} nameOf={key=>t(help[key].question)}>
                    {#snippet children(key: typeof helpKeys[number])}<p><Caption id={help[key].answer} wrap/></p>{/snippet}
                </CatalogList>
            {:else if panel === 'guide'}
                {#await import('./Guide.svelte')}<p role="status" class="loading">{t('loadingGuide')}</p>{:then mod}<mod.default {section} />{:catch}<p class="game-notice" role="alert">{t('guideUnavailableRefreshToRetry')}</p>{/await}
            {:else}
                {#await import('./AiManager.svelte')}<p role="status" class="loading">{t('loadingAI')}</p>{:then mod}<mod.default {session} />{:catch}<p class="game-notice" role="alert">{t('aiUnavailableRefreshToRetry')}</p>{/await}
            {/if}
        </div>
    {/key}
</dialog>

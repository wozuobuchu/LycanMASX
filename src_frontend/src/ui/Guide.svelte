<script lang="ts">
    import { defaultText as base } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { roles as roleSample, templates as templateSample } from '../data/catalog.ts';
    import { t } from '../i18n/ui.ts';
    import { roleIndex, templateIndex, roles, type RoleId, templates, type TemplateId } from './catalog.ts';
    import { flushSync } from 'svelte';
    import CharacterGallery from './guide/CharacterGallery.svelte';
    import CatalogList from './CatalogList.svelte';
    import RoleCardArt from './RoleCardArt.svelte';
    import RoleEmblem from './RoleEmblem.svelte';
    import RoomRules from './RoomRules.svelte';
    import type { GuideSection } from './route';

    let { section }: { section: GuideSection } = $props();
    const roleKeys = roleIndex.keys;
    const templateKeys = templateIndex.keys;
    let start = $state<RoleId>();
    let gallery = $state<CharacterGallery>();
    function openEntry(key:RoleId, button:HTMLButtonElement) {
        flushSync(() => { start = key; });
        gallery?.open(button);
    }
</script>

{#if section === 'roles'}
    <CatalogList kind="role" {openEntry} keys={roleKeys} sampleOf={key=>roleSample[key].name} nameOf={key => roles[key].name}>
        {#snippet thumbnail(key: RoleId)}
            <RoleCardArt role={key} emblemFallback />
        {/snippet}
        {#snippet summary(key: RoleId)}
            <small title={t('initialFaction')}><Caption value={t('side',{faction:roles[key].faction})} sample={base('side',{faction:roleSample[key].faction})}/></small>
            <p class="ability-preview"><Caption value={roles[key].summary} sample={roleSample[key].summary} wrap/></p>
        {/snippet}
    </CatalogList>
    {#if start}
        <CharacterGallery {start} bind:this={gallery} onclose={() => start=undefined}/>
    {/if}
{:else}
    <CatalogList kind="template" keys={templateKeys} sampleOf={key=>templateSample[key].name} nameOf={key => templates[key].name}>
        {#snippet summary(key: TemplateId)}<small class="player-count"><Caption value={t('players',{count:templates[key].players})} sample={base('players',{count:templates[key].players})}/></small>{/snippet}
        {#snippet children(key: TemplateId)}
            {const template = $derived(templates[key])}
            <RoomRules {template} />
            <h3>{t('deckTitle')}</h3>
            <ul class="deck" aria-label={t('templateDeck', {name:template.name})}>
                {#each template.deck as [role, count] (role)}
                    <li data-role={role}><RoleEmblem {role} /><span><Caption value={roles[role].name} sample={roleSample[role].name}/></span><b>×{count}</b></li>
                {/each}
            </ul>
        {/snippet}
    </CatalogList>
{/if}

<style>
    small { color: var(--muted); font: 500 12px/1.5 system-ui, sans-serif; }
    .ability-preview { margin-top: 5px; color: var(--muted); font-size: 14px; }
    .player-count { white-space: nowrap; font-variant-numeric: tabular-nums; }
    h3 { margin: 22px 0 8px; font: 500 21px/1.25 var(--title-font); }
    .deck { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: 0 24px; margin: 0; padding: 0; list-style: none; }
    .deck li { --emblem-width: 36px; display: flex; align-items: center; gap: 10px; padding: 9px 0; border-top: 1px solid var(--line); }
    .deck b { margin-inline-start: auto; color: var(--muted); font-size: 14px; font-weight: 500; font-variant-numeric: tabular-nums; }
</style>

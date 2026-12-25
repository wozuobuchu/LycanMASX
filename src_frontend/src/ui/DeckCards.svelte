<script lang="ts">
    import { t } from '../i18n/ui.ts';
    import { flushSync } from 'svelte';
    import type { DeckLock } from './deck-lock.svelte';
    import { orderedDeck, roles, type RoleId } from './catalog.ts';
    import { cardBack } from '../data/game-art';
    import { roleName } from './game-labels';
    import DetailDialog from './DetailDialog.svelte';
    import RoleCardArt from './RoleCardArt.svelte';
    import CharacterGallery from './guide/CharacterGallery.svelte';

    let {deck, lock}: {deck: Record<string, number>; lock?: DeckLock} = $props();
    const lockId = $props.id();
    let viewing = $state<{role: string; copy: number}>();
    let detail = $state<DetailDialog | CharacterGallery>();

    function open(role: string, copy: number, button: HTMLButtonElement) {
        flushSync(() => { viewing = {role, copy}; });
        detail?.open(button);
    }

    function isLocked(role: string, copy: number) {
        return lock?.card?.role === role && lock.card.copy === copy;
    }
</script>

{#snippet lockIcon(locked: boolean)}
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="1.7"
        stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
        <path d={locked ? 'M8 10V7a4 4 0 0 1 8 0v3' : 'M8 10V7a4 4 0 0 1 8 0'}/>
        <rect x="5" y="10" width="14" height="11" rx="2.5"/>
        <circle cx="12" cy="14.5" r="1" fill="currentColor" stroke="none"/>
        <path d="M12 15.5v2"/>
    </svg>
{/snippet}
<ul class="deck-cards" aria-label={t('roleCards')}>
    {#each orderedDeck(deck) as [role, count] (role)}
        {#each {length:count} as _, copy}
            {const locked = $derived(isLocked(role, copy))}
            <li>
                <button type="button" class="deck-card" aria-label={t('card', {role:roleName(role), number:copy + 1})}
                    aria-haspopup="dialog" aria-describedby={locked ? lockId : undefined}
                    onclick={event => open(role, copy, event.currentTarget)}>
                    <span class="card-face">
                        {#if Object.hasOwn(roles, role)}<RoleCardArt role={role as RoleId} emblemFallback/>
                        {:else}<img class="card-back" src={cardBack} alt=""/>{/if}
                        {#if locked}<span class="card-lock" id={lockId} role="img" aria-label={t('locked')}>{@render lockIcon(true)}</span>{/if}
                    </span>
                    <span class="card-name">{roleName(role)}</span>
                </button>
            </li>
        {/each}
    {/each}
</ul>
{#if viewing}
    {const {role, copy} = $derived(viewing)}
    {#if Object.hasOwn(roles,role)}
        <CharacterGallery bind:this={detail} start={role as RoleId} onclose={()=>viewing=undefined}>
            {#snippet card()}
                <small>{t('deck', {role:roleName(role), number:copy + 1})}</small>
                {#if lock && copy < deck[role]}
                    {const locked = $derived(isLocked(role, copy))}
                    <button class="lock-toggle" type="button" aria-label={t('lockCard')} aria-pressed={locked}
                        onclick={() => lock?.toggle(role, copy)}>{@render lockIcon(locked)}{locked ? t('unlock') : t('lockCard')}</button>
                {/if}
            {/snippet}
        </CharacterGallery>
    {:else}
        <DetailDialog bind:this={detail} kind="role" title={roleName(role)} onclose={() => viewing = undefined}>
            <p>{t('noGuideForThisRole')}</p>
        </DetailDialog>
    {/if}
{/if}

<style>
    .deck-cards {
        display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, clamp(76px, 13vw, 102px)), 1fr));
        gap: 12px 8px; margin: 0; padding: 0; list-style: none;
    }
    .deck-cards li { min-width: 0; text-align: center; }
    .deck-cards :global(img.card-back) { display: block; width: 100%; aspect-ratio: 2 / 3; }
    .deck-cards .card-name { display: block; margin-top: 4px; font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
    .deck-cards .deck-card { display: block; width: 100%; padding: 0; background: transparent; border: 0; color: inherit; }
    .deck-card:focus-visible { outline: 2px solid var(--ink); outline-offset: 2px; }
    .card-face { position: relative; display: block; border-radius: var(--control-radius); }
    @media (hover: hover) {
        .deck-card:hover .card-face { box-shadow: 0 4px 10px #70ecff44; }
    }
    @media (hover: hover) and (prefers-reduced-motion: no-preference) {
        .card-face { transition: transform 140ms ease-out, box-shadow 140ms ease-out; }
        .deck-card:hover .card-face { transform: translateY(-3px); }
    }
    .card-lock { position: absolute; top: 3px; right: 3px; display: grid; padding: 4px; clip-path:var(--cut); color:#081322; background:#cee9eb; pointer-events: none; }
    button.lock-toggle {flex:none;display:flex;align-items:center;gap:8px;background:var(--control);min-height:44px;
        border:1px solid var(--control-line);color:var(--ink);padding:6px 14px;}
    button.lock-toggle[aria-pressed="true"] { color:var(--on-silver); background:var(--silver); border-color:var(--accent); }
</style>

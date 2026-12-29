<script lang="ts">
    import Caption from './components/Caption.svelte';
    import { defaultText as base } from '../i18n/index.ts';
    import { t } from '../i18n/ui.ts';
    import { flushSync } from 'svelte';
    import DeckCards from './DeckCards.svelte';
    import type { DeckLock } from './deck-lock.svelte';
    import type { Configuration } from '../protocol/messages';
    import GameGlyph from './GameGlyph.svelte';
    import { ruleNames, ruleValueName } from './game-labels';

    let { name, sample, configuration, lock }: { name:string; sample:string; configuration: Configuration; lock?: DeckLock } = $props();
    const total = $derived(Object.values(configuration.deck).reduce((sum,count) => sum + count, 0));

    const titleId = $props.id();
    let showing = $state(false);
    let dialog = $state<HTMLDialogElement>();
    let trigger: HTMLButtonElement;

    function openDeck() {
        flushSync(() => { showing = true; });
        dialog?.showModal();
    }
</script>

<button type="button" class="icon-button" aria-label={t('deckTitle')} title={t('deckTitle')} aria-haspopup="dialog"
    bind:this={trigger} onclick={openDeck}><GameGlyph name="deck" size={20}/></button>
{#if showing}
    <dialog class="deck-dialog" aria-labelledby={titleId} bind:this={dialog}
        onclose={() => { showing = false; trigger.focus({preventScroll:true}); }}>
        <header>
            <div class="deck-title"><h2 id={titleId}><Caption id="deckTitle"/></h2><span><Caption value={t('cardCount',{role:name,count:total})} sample={base('cardCount',{role:sample,count:total})}/></span></div>
            <button type="button" class="icon-button" aria-label={t('closeDeck')} onclick={() => dialog?.close()}><GameGlyph name="close"/></button>
        </header>
        <div class="deck-body">
            <DeckCards deck={configuration.deck} {lock}/>
            <h3>{t('houseRules')}</h3>
            <ul class="deck-rules" aria-label={t('gameRules')}>
                {#each Object.entries(ruleNames) as [key, label]}
                    <li><Caption fixed wrap value={label}/> <strong><Caption fixed wrap value={ruleValueName(configuration.rules[key])}/></strong></li>
                {/each}
            </ul>
        </div>
    </dialog>
{/if}

<style>
    .deck-dialog {
        width: min(740px, calc(100vw - 24px)); max-height: calc(100dvh - 32px); margin: auto; padding: 0;
        color: var(--ink); background: var(--sheet); border: 1px solid var(--rim);
    }
    .deck-dialog[open] { display: flex; flex-direction: column; }
    header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 14px; border-bottom: 1px solid var(--rim); }
    .deck-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 12px; }
    .deck-title span { font-size: 14px; color: var(--muted); }
    .deck-body { padding: 14px; overflow-y: auto; overscroll-behavior: contain; }
    h3 { border-top: 1px solid var(--rim); padding-top: 12px; }
    .deck-rules {
        container-type:inline-size; display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); gap:6px;
        margin:0; padding:0; list-style:none; font-size:12px;
    }
    .deck-rules li {
        display:grid; grid-template-columns:minmax(0,1fr) 6em; align-items:center; gap:2px 6px;
        padding:6px 10px; background:var(--control); border:1px solid var(--hairline);
    }
    .deck-rules strong {color:var(--accent); text-align:end;}
    @container (width < 48em) {
        .deck-rules li {grid-template-columns:1fr; text-align:center; padding:5px 2px;}
        .deck-rules strong {text-align:inherit;}
    }
    @container (width < 24em) {
        .deck-rules li {line-height:1.3;}
        .deck-rules li > :global(.caption-frame) {--caption-height:2lh;}
    }
    @media(max-width:520px) {.deck-rules {gap:4px;}}
</style>

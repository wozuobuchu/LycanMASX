<script lang="ts">
    import { flushSync } from 'svelte';
    import DeckCards from './DeckCards.svelte';
    import type { DeckLock } from './deck-lock.svelte';
    import type { Configuration } from '../protocol/messages';
    import GameGlyph from './GameGlyph.svelte';
    import InfoCells from './InfoCells.svelte';
    import { ruleNames, ruleValueName } from './game-labels';

    let { name, configuration, lock }: { name: string; configuration: Configuration; lock?: DeckLock } = $props();
    const groups = $derived(Object.entries(configuration.deck));
    const total = $derived(groups.reduce((sum, [, count]) => sum + count, 0));
    const ruleCells = $derived(Object.entries(ruleNames).map(([key, label]) =>
        label + ' ' + ruleValueName(configuration.rules[key])));

    const titleId = $props.id();
    let showing = $state(false);
    let dialog = $state<HTMLDialogElement>();
    let trigger: HTMLButtonElement;

    function openDeck() {
        flushSync(() => { showing = true; });
        dialog?.showModal();
    }
</script>

<button type="button" class="icon-button" aria-label="配牌" title="配牌" aria-haspopup="dialog"
    bind:this={trigger} onclick={openDeck}><GameGlyph name="deck" size={20}/></button>
{#if showing}
    <dialog class="deck-dialog" aria-labelledby={titleId} bind:this={dialog}
        onclose={() => { showing = false; trigger.focus({preventScroll:true}); }}>
        <header>
            <div class="deck-title"><h2 id={titleId}>配牌</h2><span>{name} {total} 张</span></div>
            <button type="button" class="icon-button" aria-label="关闭配牌" onclick={() => dialog?.close()}><GameGlyph name="close"/></button>
        </header>
        <div class="deck-body">
            <DeckCards deck={configuration.deck} {lock}/>
            <h3>房规</h3>
            <InfoCells label="本局房规" items={ruleCells}/>
        </div>
    </dialog>
{/if}

<style>
    .deck-dialog {
        width: min(740px, calc(100vw - 24px)); max-height: calc(100dvh - 32px); margin: auto; padding: 0;
        color: var(--ink); background: var(--paper); border: 1px solid var(--rim); border-radius: 7px;
    }
    .deck-dialog[open] { display: flex; flex-direction: column; }
    header { display: flex; align-items: center; justify-content: space-between; gap: 12px; padding: 8px 14px; border-bottom: 1px solid var(--rim); }
    .deck-title { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 12px; }
    .deck-title span { font-size: 14px; color: var(--muted); }
    .deck-body { padding: 14px; overflow-y: auto; overscroll-behavior: contain; }
    h3 { border-top: 1px solid var(--rim); padding-top: 12px; }
</style>

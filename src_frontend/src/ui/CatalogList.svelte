<script lang="ts" generics="Key extends string">
    import Caption from './components/Caption.svelte';
    import { localized, t } from '../i18n/ui.ts';
    import { flushSync, type Snippet } from 'svelte';
    import DetailDialog from './DetailDialog.svelte';

    let { keys, nameOf, kind, thumbnail, summary, children, openEntry }: {
        keys: readonly Key[];
        nameOf: (key: Key) => string;
        kind: 'role' | 'template' | 'help';
        thumbnail?: Snippet<[Key]>;
        summary?: Snippet<[Key]>;
        children?: Snippet<[Key]>;
        openEntry?: (key: Key, button: HTMLButtonElement) => void;
    } = $props();
    const labels = localized({ role:'role', template:'preset', help:'help' });
    let selected = $state<Key>();
    let detail = $state<DetailDialog>();

    function open(key: Key, button: HTMLButtonElement) {
        if (openEntry) return openEntry(key,button);
        flushSync(() => { selected = key; });
        detail?.open(button);
    }
</script>

<ul class={['catalog-list', {guide: kind !== 'help'}]} aria-label={kind === 'help' ? t('helpTopics') : t('guide', {kind:labels[kind]})}>
    {#each keys as key (key)}
        <li class={['catalog-row', { 'role-card': kind === 'role', selected: selected === key }]}
            data-role={kind === 'role' ? key : undefined} data-template={kind === 'template' ? key : undefined}>
            {@render thumbnail?.(key)}
            <div class="row-copy">
                <h3><button type="button" aria-haspopup="dialog" onclick={event => open(key, event.currentTarget)}><Caption fixed wrap value={nameOf(key)} /></button></h3>
                {@render summary?.(key)}
            </div>
        </li>
    {/each}
</ul>
{#if selected !== undefined}
    <DetailDialog bind:this={detail} {kind} title={nameOf(selected)} onclose={() => selected = undefined}>
        {@render children?.(selected)}
    </DetailDialog>
{/if}

<style>
    .catalog-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 3px; }
    .catalog-row {
        position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
        gap: 12px; min-height: 56px; padding: 5px 8px; border-radius: var(--control-radius);
    }
    .catalog-row.role-card { grid-template-columns: clamp(48px, 6vw, 64px) minmax(0, 1fr) auto; align-items: start; padding-block:14px; }
    /* Leave room for the panel's vertical scrollbar on narrow screens. */
    @media (max-width:360px) {
        .catalog-row {padding-inline:4px; gap:6px;}
    }
    .guide {gap:0;}
    .guide .catalog-row {padding-inline:clamp(12px,2vw,18px);}
    .row-copy { display: flex; align-items: center; gap: 8px; }
    .role-card .row-copy { display: block; }
    .catalog-row + .catalog-row::before {
        content: ''; position: absolute; inset: -2px 0 auto; height: 1px; background: var(--line); pointer-events: none;
    }
    .guide .catalog-row + .catalog-row::before {top:0;}
    .catalog-row::after {
        content: ''; width: 6px; height: 6px; margin-inline-end: 3px;
        border: solid var(--muted); border-width: 1px 1px 0 0; transform: rotate(45deg); pointer-events: none;
    }
    .role-card::after { margin-top: 10px; }
    h3 { flex:1; min-width:0; margin:0; container-type:inline-size; }
    h3 button {
        display:block; width:100%; border:0; padding:0; background:transparent; color:inherit;
        font:500 clamp(15px,11cqi,18px)/1.25 var(--title-font); text-align:start; -webkit-tap-highlight-color:transparent;
        --caption-height:2lh;
    }
    @container (width >= 224px) {
        .role-card h3 button {font-size:19px; --caption-height:1lh;}
    }
    h3 button::after { content: ''; position: absolute; inset: 0; }
    h3 button:focus-visible { outline: none; }
    @media (hover: hover) {
        .catalog-row:hover { background: var(--item-hover); }
    }
    .catalog-row.selected, .catalog-row:active { background: var(--item-selected); }
    .catalog-row:has(button:focus-visible) {
        --muted: var(--item-focus-ink);
        background: var(--item-focus); color: var(--item-focus-ink); forced-color-adjust: none;
    }
</style>

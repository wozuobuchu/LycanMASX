<script lang="ts" generics="Key extends string">
    import Caption from './components/Caption.svelte';
    import { localized, t } from '../i18n/ui.ts';
    import { flushSync, type Snippet } from 'svelte';
    import DetailDialog from './DetailDialog.svelte';

    let { keys, sampleOf, nameOf, kind, thumbnail, summary, children, openEntry }: {
        keys: readonly Key[];
        sampleOf: (key: Key) => string;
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

<ul class="catalog-list" aria-label={kind === 'help' ? t('helpTopics') : t('guide', {kind:labels[kind]})}>
    {#each keys as key (key)}
        <li class={['catalog-row', { 'role-card': kind === 'role', selected: selected === key }]}
            data-role={kind === 'role' ? key : undefined} data-template={kind === 'template' ? key : undefined}>
            {@render thumbnail?.(key)}
            <div class="row-copy">
                <h3><button type="button" aria-haspopup="dialog" onclick={event => open(key, event.currentTarget)}><Caption value={nameOf(key)} sample={sampleOf(key)} wrap={kind === 'help'} /></button></h3>
                {@render summary?.(key)}
            </div>
        </li>
    {/each}
</ul>
{#if selected !== undefined}
    <DetailDialog bind:this={detail} {kind} title={nameOf(selected)} sample={sampleOf(selected)} onclose={() => selected = undefined}>
        {@render children?.(selected)}
    </DetailDialog>
{/if}

<style>
    .catalog-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 3px; }
    .catalog-row {
        position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
        gap: 12px; min-height: 56px; padding: 14px 8px; border-radius: var(--control-radius);
    }
    .catalog-row.role-card { grid-template-columns: clamp(48px, 6vw, 64px) minmax(0, 1fr) auto; align-items: start; }
    .role-card {background:var(--glass);}
    .role-card:hover {box-shadow:inset 2px 0 var(--accent);}
    .row-copy { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
    .role-card .row-copy { display: block; }
    .role-card h3 { container-type:inline-size; }
    .role-card h3 :global(.caption-frame > bdi) { width:100cqi; }
    .catalog-row + .catalog-row::before {
        content: ''; position: absolute; inset: -2px 0 auto; height: 1px; background: var(--line); pointer-events: none;
    }
    .catalog-row::after {
        content: ''; width: 6px; height: 6px; margin-inline-end: 3px;
        border: solid var(--muted); border-width: 1px 1px 0 0; transform: rotate(45deg); pointer-events: none;
    }
    .role-card::after { margin-top: 10px; }
    h3 { margin: 0; font: 500 21px/1.25 var(--title-font); }
    h3 button { border: 0; padding: 0; background: transparent; color: inherit; font: inherit; text-align: start; -webkit-tap-highlight-color: transparent; }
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

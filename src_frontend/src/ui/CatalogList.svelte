<script lang="ts" generics="Key extends string">
    import { flushSync, type Snippet } from 'svelte';
    import Icon from './Icon.svelte';

    let { keys, nameOf, kind, thumbnail, summary, children }: {
        keys: readonly Key[];
        nameOf: (key: Key) => string;
        kind: 'role' | 'template' | 'help';
        thumbnail?: Snippet<[Key]>;
        summary?: Snippet<[Key]>;
        children: Snippet<[Key]>;
    } = $props();
    const labels = { role: '角色', template: '模板', help: '帮助' };
    const titleId = $props.id();
    let selected = $state<Key>();
    let opener: HTMLButtonElement;
    let dialog = $state<HTMLDialogElement>();
    let closeButton = $state<HTMLButtonElement>();
    let readingArea = $state<HTMLElement>();

    function open(key: Key, button: HTMLButtonElement) {
        opener = button;
        // Mount the contents before native dialog focusing steps run.
        flushSync(() => { selected = key; });
        dialog?.showModal();
    }
    function restoreFocus(closed: HTMLDialogElement) {
        // A previous close event can arrive after the entry has already reopened.
        if (closed !== dialog || closed.open) return;
        selected = undefined;
        opener.focus({ preventScroll: true });
    }
    function cycleFocus(event: KeyboardEvent) {
        if (event.key !== 'Tab') return;
        if (event.shiftKey && document.activeElement === closeButton) {
            event.preventDefault();
            readingArea?.focus({ preventScroll: true });
        } else if (!event.shiftKey && document.activeElement === readingArea) {
            event.preventDefault();
            closeButton?.focus({ preventScroll: true });
        }
    }
</script>

<ul class="catalog-list" aria-label={kind === 'help' ? '帮助主题' : labels[kind] + '图鉴'}>
    {#each keys as key (key)}
        <li class="catalog-row" class:role-card={kind === 'role'} class:selected={selected === key}
            data-role={kind === 'role' ? key : undefined} data-template={kind === 'template' ? key : undefined}>
            {@render thumbnail?.(key)}
            <div class="row-copy">
                <h3><button type="button" aria-haspopup="dialog" onclick={event => open(key, event.currentTarget)}>{nameOf(key)}</button></h3>
                {@render summary?.(key)}
            </div>
        </li>
    {/each}
</ul>
{#if selected !== undefined}
    <dialog class="catalog-detail" class:role-detail={kind === 'role'} class:help-detail={kind === 'help'}
        closedby="any" aria-labelledby={titleId} bind:this={dialog}
        onclose={event => restoreFocus(event.currentTarget)} onkeydown={cycleFocus}>
        <header class="detail-head">
            <h2 id={titleId}>{nameOf(selected)}</h2>
            <button type="button" class="close" aria-label={'关闭' + labels[kind] + '详情'} bind:this={closeButton}
                onclick={() => dialog?.close()}><Icon name="close" /></button>
        </header>
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (The reading area supports keyboard scrolling.) -->
        <section class="detail-body" aria-label={labels[kind] + '详情'} tabindex="0" bind:this={readingArea}>
            {@render children(selected)}
        </section>
    </dialog>
{/if}

<style>
    .catalog-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 3px; }
    .catalog-row {
        position: relative; display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center;
        gap: 12px; min-height: 56px; padding: 14px 8px; border-radius: var(--control-radius);
    }
    .catalog-row.role-card { grid-template-columns: clamp(48px, 6vw, 64px) minmax(0, 1fr) auto; align-items: start; }
    .row-copy { display: flex; align-items: baseline; justify-content: space-between; gap: 8px; }
    .role-card .row-copy { display: block; }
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
    .catalog-detail {
        --sheet-width: 640px;
        width: min(var(--sheet-width), calc(100% - 24px)); max-width: none; max-height: calc(100dvh - 32px);
        margin: auto; padding: 0; overflow: hidden; color: var(--ink); background: var(--panel);
        border: 1px solid var(--control-line); border-radius: var(--panel-radius); box-shadow: 0 16px 48px rgb(48 43 53 / .22);
    }
    .role-detail { --sheet-width: 800px; }
    .help-detail { --sheet-width: 520px; }
    .catalog-detail[open] { display: flex; flex-direction: column; }
    :global(html):has(.catalog-detail:modal) { overflow: hidden; }
    .catalog-detail::backdrop { background: rgb(48 43 53 / .48); }
    .detail-head { flex: none; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 9px 12px 9px clamp(16px, 4vw, 28px); border-bottom: 1px solid var(--line); }
    .detail-head h2 { font-size: clamp(26px, 5vw, 34px); }
    .detail-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: clamp(16px, 4vw, 28px); }
    .detail-body:focus-visible { outline-offset: -3px; }
</style>

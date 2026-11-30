<script lang="ts">
    import type { Snippet } from 'svelte';
    import Icon from './Icon.svelte';

    let { title, kind, onclose, controls, children }: {
        title: string;
        kind: 'role' | 'template' | 'help';
        onclose: () => void;
        controls?: Snippet;
        children: Snippet;
    } = $props();
    const labels = { role: '角色', template: '模板', help: '帮助' };
    const titleId = $props.id();
    let dialog: HTMLDialogElement;
    let readingArea: HTMLElement;

    export function open(button: HTMLButtonElement) {
        // Native dismissal restores this card, including on devices where tapping does not focus it.
        button.focus({ preventScroll: true });
        // Retain only the space the page scrollbar occupied before the modal locks scrolling.
        dialog.classList.toggle('keep-scrollbar-gutter', window.innerWidth > document.documentElement.clientWidth);
        dialog.showModal();
    }
    function dismissed() {
        // A close event can arrive after the same entry has already reopened.
        if (!dialog.open) onclose();
    }
    function cycleFocus(event: KeyboardEvent) {
        if (event.key !== 'Tab') return;
        const firstButton = dialog.querySelector('button');
        if (event.shiftKey && document.activeElement === firstButton) {
            event.preventDefault();
            readingArea.focus({ preventScroll: true });
        } else if (!event.shiftKey && document.activeElement === readingArea) {
            event.preventDefault();
            firstButton?.focus({ preventScroll: true });
        }
    }
</script>

<dialog class="catalog-detail" class:role-detail={kind === 'role'} class:help-detail={kind === 'help'}
    closedby="any" aria-labelledby={titleId} bind:this={dialog} onclose={dismissed} onkeydown={cycleFocus}>
    <header class="detail-head">
        <h2 id={titleId}>{title}</h2>
        {@render controls?.()}
        <button type="button" class="close" aria-label={'关闭' + labels[kind] + '详情'}
            onclick={() => dialog.close()}><Icon name="close" /></button>
    </header>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The reading area supports keyboard scrolling.) -->
    <section class="detail-body" aria-label={labels[kind] + '详情'} tabindex="0" bind:this={readingArea}>
        {@render children()}
    </section>
</dialog>

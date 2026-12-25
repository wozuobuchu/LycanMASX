<script lang="ts">
    import Caption from './components/Caption.svelte';
    import { localized, t } from '../i18n/ui.ts';
    import type { Snippet } from 'svelte';
    import Icon from './Icon.svelte';

    let { title, sample, kind, onclose, controls, children }: {
        title: string;
        sample?:string;
        kind: 'role' | 'template' | 'help';
        onclose: () => void;
        controls?: Snippet;
        children: Snippet;
    } = $props();
    const labels = localized({ role:'role', template:'preset', help:'help' });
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

<dialog class={['catalog-detail', { 'role-detail': kind === 'role', 'help-detail': kind === 'help' }]}
    closedby="any" aria-labelledby={titleId} bind:this={dialog} onclose={dismissed} onkeydown={cycleFocus}>
    <header class="detail-head">
        <h2 id={titleId}><Caption value={title} sample={sample ?? title} wrap/></h2>
        {@render controls?.()}
        <button type="button" class="close" aria-label={t('closeDetails', {kind:labels[kind]})}
            onclick={() => dialog.close()}><Icon name="close" /></button>
    </header>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The reading area supports keyboard scrolling.) -->
    <section class="detail-body" aria-label={t('details', {kind:labels[kind]})} tabindex="0" bind:this={readingArea}>
        {@render children()}
    </section>
</dialog>

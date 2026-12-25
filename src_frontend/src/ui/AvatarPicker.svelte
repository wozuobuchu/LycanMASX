<script lang="ts">
    import { defaultText as base } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { dictionaries, Language } from '../i18n/index.ts';
    const {avatarNames} = dictionaries[Language.Simplified];
    import { t } from '../i18n/ui.ts';
    import { flushSync } from 'svelte';
    import { avatarsById, modelAvatars, publicAvatars, type AvatarSymbol } from '../data/avatars';
    import { avatarHref } from '../data/game-art';
    import Icon from './Icon.svelte';

    let { avatar = $bindable(), bot }: { avatar?: number; bot: boolean } = $props();
    const selected = $derived(avatar === undefined ? undefined : avatarsById.get(avatar));
    let showing = $state(false);
    let dialog = $state<HTMLDialogElement>();
    const titleId = $props.id();

    function openPicker() {
        flushSync(() => { showing = true; });
        dialog?.showModal();
        dialog?.querySelector<HTMLButtonElement>('[aria-pressed="true"]')?.focus();
    }

    function choose(value: number | undefined) {
        avatar = value;
        dialog?.close();
    }
</script>

{#snippet thumbnail(key: AvatarSymbol | undefined)}
    {#if key === undefined}
        <svg class="automatic" viewBox="0 0 64 64" aria-hidden="true">
            <rect x="13" y="13" width="38" height="38" rx="8" fill="none" stroke="currentColor" stroke-width="3"/>
            <g fill="currentColor"><circle cx="23" cy="23" r="3"/><circle cx="41" cy="23" r="3"/>
                <circle cx="32" cy="32" r="3"/><circle cx="23" cy="41" r="3"/><circle cx="41" cy="41" r="3"/></g>
        </svg>
    {:else}
        <svg viewBox="0 0 64 64" aria-hidden="true"><use href={avatarHref(key)}/></svg>
    {/if}
{/snippet}

{#snippet option(portrait: {id: number; key: AvatarSymbol; name: string})}
    <button type="button" class="option" aria-pressed={avatar === portrait.id} onclick={() => choose(portrait.id)}>
        {@render thumbnail(portrait.key)}<Caption value={portrait.name} sample={avatarNames[portrait.id] ?? portrait.name}/>
    </button>
{/snippet}

<button type="button" class="avatar-trigger" aria-haspopup="dialog" onclick={openPicker}>
    {@render thumbnail(selected?.key)}
    <span class="current"><span><Caption id="avatar"/></span><strong><Caption value={selected?.name ?? t('auto')} sample={selected ? avatarNames[selected.id] ?? selected.name : base('auto')}/></strong></span>
    <span class="change"><Caption id="chooseAvatar"/><Icon name="forward"/></span>
</button>

{#if showing}
    <dialog class="avatar-dialog" closedby="any" aria-labelledby={titleId} bind:this={dialog}
        onclose={event => { if (!event.currentTarget.open) showing = false; }}>
        <header><h2 id={titleId}><Caption id="chooseAvatar"/></h2>
            <button type="button" class="close" aria-label={t('closeAvatarPicker')} onclick={() => dialog?.close()}><Icon name="close"/></button>
        </header>
        <div class="catalog">
            <div class="options">
                <button type="button" class="option auto-option" aria-pressed={avatar === undefined} onclick={() => choose(undefined)}>
                    {@render thumbnail(undefined)}{t('auto')}</button>
                {#each publicAvatars as portrait (portrait.id)}{@render option(portrait)}{/each}
            </div>
            {#if bot}
                <section class="model-gallery" aria-label={t('aiAvatars')}>
                    <h3>{t('aiAvatars')}</h3>
                    <div class="options">
                        {#each modelAvatars as portrait (portrait.id)}{@render option(portrait)}{/each}
                    </div>
                </section>
            {/if}
        </div>
    </dialog>
{/if}

<style>
    .option {
        color: var(--ink); background: var(--panel); border: 1px solid var(--control-line);
        border-radius: var(--control-radius);
    }
    .avatar-trigger {
        display:flex; align-items:center; gap:8px; min-height:48px; padding:4px 0; text-align:start;
        color:var(--ink); background:transparent; border:0; border-bottom:1px solid var(--line);
    }
    .avatar-trigger > svg {width:34px; height:34px; flex:none;}
    .option > svg {width:54px; height:54px; flex:none;}
    .option:not(.auto-option) > svg {filter:drop-shadow(0 2px 1px #173c4a4d);}
    .automatic {color:var(--accent);}
    .current {display:flex; flex-wrap:wrap; gap:6px; font-size:14px;}
    .current strong {font-weight:500;}
    .current > span, .change {font-size:14px; color:var(--muted);}
    .change { display: inline-flex; align-items: center; gap: 4px; margin-inline-start: auto; }
    .change :global(svg) { width: 16px; }
    .avatar-dialog {
        width: min(608px, calc(100% - 24px)); max-height: calc(100dvh - 24px); margin: auto; padding: 0;
        color: var(--ink); background:var(--sheet); border: 1px solid var(--control-line);
        border-radius: var(--panel-radius); box-shadow: var(--shadow);
    }
    .avatar-dialog[open] { display: flex; flex-direction: column; }
    .avatar-dialog::backdrop { background: var(--scrim); }
    header { display: flex; flex: none; align-items: center; justify-content: space-between; padding: 6px 8px 6px 16px; border-bottom: 1px solid var(--line); }
    h2 { font-size: 26px; }
    .catalog { overflow-y: auto; overscroll-behavior: contain; padding: 14px; }
    .options { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 80px), 1fr)); gap: 8px; }
    .model-gallery { margin-top: 16px; padding-top: 12px; border-top: 1px solid var(--line); }
    .model-gallery h3 { margin: 0 0 10px; font-size: 14px; color: var(--muted); }
    .option { color:var(--ink); background:var(--control); clip-path:polygon(8px 0,100% 0,100% calc(100% - 8px),calc(100% - 8px) 100%,0 100%,0 8px); position: relative; display: grid; place-items: center; gap: 3px; padding: 6px 4px 4px; border-color: var(--line); font-size: 14px; }
    .option :global(.caption-frame) {width:100%;}
    .option:focus-visible {outline-offset:-3px;}
    .auto-option { grid-column: 1 / -1; display: flex; gap: 10px; padding: 8px; }
    .auto-option > svg { width: 32px; height: 32px; }
    .option[aria-pressed=true] {background:var(--item-selected);box-shadow:inset 0 -3px var(--accent); border-color: var(--accent); }
    .option[aria-pressed=true]::after {
        content: ''; position: absolute; top: 8px; right: 9px; width: 5px; height: 9px;
        border: solid var(--accent); border-width: 0 2px 2px 0; transform: rotate(45deg);
    }
    @media (hover: hover) {
        .avatar-trigger:hover, .option:hover { background: var(--item-hover); border-color: var(--accent); }
    }
</style>

<script lang="ts">
    import { tick } from 'svelte';
    import { languages, languageNames, dictionaries, type Language } from '../i18n/index.ts';
    import { t, setLanguage, uiLanguage, uiPreference } from '../i18n/ui.ts';

    type Props = { profile?:Language; disabled?:boolean; locked?:boolean; select?:(value:Language)=>void };
    let { profile, disabled = false, locked = false, select }:Props = $props();
    const id = $props.id();
    const isAI = $derived(profile !== undefined);
    const title = $derived(isAI ? t('aiLanguage') : t('uiLanguage'));
    const selected = $derived(profile ?? uiPreference());
    const options = $derived(isAI ? languages : [null,...languages]);
    let trigger:HTMLButtonElement, sheet:HTMLDivElement, menu:HTMLDivElement;
    let open = $state(false), index = $state(0);

    function position() {
        if (!open) return;
        const anchor = trigger.getBoundingClientRect();
        const {width,height} = menu.getBoundingClientRect();
        const right = isAI ? anchor.right - width : trigger.closest('.room-dock')!.getBoundingClientRect().right + 8;
        const top = !isAI ? anchor.bottom - height :
            anchor.bottom + height + 16 <= innerHeight ? anchor.bottom + 8 : anchor.top - height - 8;
        menu.style.left = Math.max(8, Math.min(innerWidth - width - 8,right)) + 'px';
        menu.style.top = Math.max(8, Math.min(innerHeight - height - 8,top)) + 'px';
    }

    function focusItem(next:number) {
        index = (next + options.length) % options.length;
        const item = menu.querySelectorAll('button')[index];
        item?.focus({preventScroll:true});
        item?.scrollIntoView({block:'nearest'});
    }
    function close() {
        if (!open) return;
        open = false;
        sheet.hidePopover();
        trigger.focus({preventScroll:true});
    }
    async function show() {
        if (disabled || locked || open) return;
        trigger.focus({preventScroll:true});
        sheet.showPopover();
        open = true;
        await tick();
        if (open) { position(); focusItem(options.indexOf(selected)); }
    }
    function choose(value:Language|null) {
        close();
        if (disabled || locked) return;
        if (!isAI) setLanguage(value);
        else if (value) select?.(value);
    }
    function key(event:KeyboardEvent) {
        if (!open) return;
        if (event.key === 'Tab') { close(); return; }
        switch (event.key) {
            case 'Escape': close(); break;
            case 'Home': focusItem(0); break;
            case 'End': focusItem(options.length-1); break;
            case 'ArrowUp': case 'ArrowLeft': focusItem(index-1); break;
            case 'ArrowDown': case 'ArrowRight': focusItem(index+1); break;
            default: return;
        }
        event.stopPropagation();
        event.preventDefault();
    }
    $effect(() => {
        if (open && (disabled || locked)) close();
    });
</script>

<svelte:window onresize={position}/>
<button type="button" data-language={isAI ? 'ai' : 'ui'} class={['language', {globe:!isAI}]}
    bind:this={trigger} disabled={locked || disabled} aria-expanded={open} aria-controls={id} aria-haspopup="menu"
    aria-label={title + ' · ' + languageNames[profile ?? uiLanguage()] + (locked ? ' · ' + t('lockedProfile') : '')}
    title={locked ? t('lockedProfile') : title} onclick={show}>
    {#if profile}
        {dictionaries[profile].messages.shortLanguage}
        {#if locked}
            <svg width="14" height="14" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 8V5a4 4 0 0 1 8 0v3M3 8h14v10H3Z"/></svg>
        {:else}<span aria-hidden="true">▾</span>{/if}
    {:else}
        <svg width="20" height="20" viewBox="0 0 24 24" aria-hidden="true">
            <circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4.5" ry="10"/><path d="M2 12H22M4 6.5Q12 9 20 6.5M4 17.5Q12 15 20 17.5"/>
        </svg>
    {/if}
</button>
<div popover="manual" data-language="overlay" bind:this={sheet}>
    <button class="shield" type="button" tabindex="-1" aria-label={t('hide')} onclick={close}></button>
    <div role="menu" tabindex="-1" id={id} aria-label={title} bind:this={menu} onkeydown={key}>
        <strong>{title}</strong>
        <div class="options" role="presentation">
            {#each options as value,i}
                <button type="button" role="menuitemradio" aria-checked={selected===value} tabindex={index===i ? 0 : -1}
                    lang={value ?? uiLanguage()} onclick={()=>choose(value)}>
                    {value ? languageNames[value] : t('followBrowser')}
                    <span aria-hidden="true">{selected===value ? '✓' : ''}</span>
                </button>
            {/each}
        </div>
    </div>
</div>
<style>
    .language {
        display:flex; justify-content:center; align-items:center; gap:4px; width:60px; height:44px;
        background:var(--silver); color:var(--on-silver); border:1px solid #82acbd; padding:0;
        font:600 13px/1 var(--latin); cursor:pointer; flex:none;
    }
    .language.globe {width:44px;}
    .language:disabled {cursor:default;}
    .language:enabled:is(:hover,[aria-expanded=true]) {background:#b4d7e5;}
    svg {fill:none;stroke:currentColor;stroke-width:1.65;}
    [popover] {position:fixed; inset:0; margin:0; width:100%; height:100%; border:0; padding:0; background:transparent;}
    .shield {position:absolute; inset:0; width:100%; height:100%; background:transparent; border:0;}
    [role=menu] {
        position:absolute; display:flex; flex-direction:column; width:min(224px,100% - 16px);
        max-height:calc(100% - 16px); background:#e8f4f9; color:#153d53; border:1px solid #8eb4c3;
        box-shadow:0 10px 26px #04192940; font:500 14px/1.2 var(--latin);
    }
    strong,.options button {display:flex; align-items:center; justify-content:space-between; padding:0 14px; height:44px; flex:none;}
    strong {border-bottom:1px solid #abc9d6; font-size:14px;}
    .options {overflow:auto; overscroll-behavior:contain;}
    .options button {width:100%; background:none; border:0; color:inherit; cursor:pointer; font:inherit; white-space:nowrap;}
    .options button:is([aria-checked=true],:hover) {background:#cce4ed;}
    .options button:focus-visible,.language:focus-visible {outline:2px solid #22607e;outline-offset:-3px;}
    .options span {width:16px;}
</style>

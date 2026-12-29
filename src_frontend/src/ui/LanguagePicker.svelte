<script lang="ts">
    import { tick } from 'svelte';
    import { languages, languageCodes, languageNames, type Language } from '../i18n/index.ts';
    import { t, setLanguage, uiLanguage, uiPreference } from '../i18n/ui.ts';
    import Icon from './Icon.svelte';

    type Props = { profile?:Language; disabled?:boolean; locked?:boolean; select?:(value:Language)=>void; open?:boolean };
    let { profile, disabled = false, locked = false, select, open = $bindable(false) }:Props = $props();
    const id = $props.id();
    const isAI = $derived(profile !== undefined);
    const title = $derived(isAI ? t('aiLanguage') : t('uiLanguage'));
    const selected = $derived(profile ?? uiPreference());
    const options = $derived(isAI ? languages : [null,...languages]);
    let trigger:HTMLButtonElement, sheet:HTMLDivElement, menu:HTMLDivElement;
    let index = $state(0);

    function position() {
        if (!open) return;
        const anchor = trigger.getBoundingClientRect();
        const {width,height} = menu.getBoundingClientRect();
        const rail = trigger.closest('.room-dock')!.getBoundingClientRect();
        const left = isAI ? anchor.left : rail.right + 8;
        // Only the rail remains clickable through the shield. A dismissal must never play a turn.
        sheet.style.setProperty('--rail-top',rail.top+'px');
        sheet.style.setProperty('--rail-right',rail.right+'px');
        sheet.style.setProperty('--rail-bottom',rail.bottom+'px');
        const top = !isAI ? anchor.bottom - height :
            anchor.bottom + height + 16 <= sheet.clientHeight ? anchor.bottom + 8 : anchor.top - height - 8;
        menu.style.left = Math.max(8, Math.min(sheet.clientWidth - width - 8,left)) + 'px';
        menu.style.top = Math.max(8, Math.min(sheet.clientHeight - height - 8,top)) + 'px';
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
        trigger.focus({preventScroll:true});
    }
    function dismissOnRailGap(event:MouseEvent) {
        // The shield leaves the whole rail exposed, including the gaps between its controls.
        if (open && event.target instanceof Element && event.target.matches('.room-dock, .tool-rail')) close();
    }
    $effect(() => {
        if (!open) return;
        const popup = sheet;
        popup.showPopover();
        void tick().then(() => {
            if (open && popup.isConnected) { position(); focusItem(options.indexOf(selected)); }
        });
        return () => popup.hidePopover();
    });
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

<svelte:window onresize={position} onclick={dismissOnRailGap}/>
<button type="button" data-language={isAI ? 'ai' : 'ui'} class={isAI ? 'language' : 'tool-item'} id={isAI ? undefined : 'tool-language'}
    bind:this={trigger} disabled={locked || disabled} aria-expanded={open} aria-controls={id} aria-haspopup="menu"
    aria-label={(profile ? languageCodes[profile] : 'LANG') + ' · ' + title + ' · ' + languageNames[profile ?? uiLanguage()] + (locked ? ' · ' + t('lockedProfile') : '')}
    title={locked ? t('lockedProfile') : title} onclick={()=>{if (open) close(); else open = true;}}>
    {#if profile}
        <span lang="en" translate="no">{languageCodes[profile]}</span>
        {#if locked}
            <svg width="14" height="14" viewBox="0 0 20 20" aria-hidden="true"><path d="M6 8V5a4 4 0 0 1 8 0v3M3 8h14v10H3Z"/></svg>
        {:else}<span aria-hidden="true">▾</span>{/if}
    {:else}
        <Icon name="language"/><span lang="en" translate="no">LANG</span>
    {/if}
</button>
<div popover="manual" data-language="overlay" bind:this={sheet}>
    <button class="shield" type="button" tabindex="-1" aria-label={t('hide')} onclick={close}></button>
    <div role="menu" tabindex="-1" id={id} aria-label={title} bind:this={menu} onkeydown={key}>
        <strong lang="en" translate="no">{isAI ? 'AI LANG' : 'UI LANG'}</strong>
        <div class="options" role="presentation">
            {#each options as value,i}
                <button type="button" role="menuitemradio" aria-checked={selected===value} tabindex={index===i ? 0 : -1}
                    title={value ? languageNames[value] : t('followBrowser')} onclick={()=>choose(value)}>
                    <bdi lang="en" translate="no">{value ? languageCodes[value] : 'AUTO'}</bdi>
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
    .language:disabled {cursor:default;}
    .language:enabled:is(:hover,[aria-expanded=true]) {background:#b4d7e5;}
    svg {fill:none;stroke:currentColor;stroke-width:1.65;}
    [popover] {position:fixed; inset:0; margin:0; width:100%; height:100%; border:0; padding:0; background:transparent; pointer-events:none;}
    .shield {
        position:absolute; inset:0; width:100%; height:100%; background:transparent; border:0; pointer-events:auto;
        clip-path:polygon(0 0,100% 0,100% 100%,0 100%,0 var(--rail-bottom),var(--rail-right) var(--rail-bottom),
            var(--rail-right) var(--rail-top),0 var(--rail-top));
    }
    [role=menu] {
        pointer-events:auto;
        position:absolute; display:flex; flex-direction:column; width:min(144px,100% - 16px);
        max-height:calc(100% - 16px); background:var(--sheet); color:var(--ink); border:1px solid var(--control-line);
        box-shadow:var(--shadow); font:500 14px/1.2 var(--latin);
    }
    strong,.options button {display:flex; align-items:center; justify-content:space-between; padding:0 14px; height:44px; flex:none;}
    strong {background:var(--veil);border-bottom:1px solid var(--line);font-size:13px;letter-spacing:.08em;}
    .options {overflow:auto; overscroll-behavior:contain;}
    .options button {width:100%; background:none; border:0; color:inherit; cursor:pointer; font:inherit; white-space:nowrap;}
    .options button[aria-checked=true] {background:var(--silver);color:var(--on-silver);font-weight:700;}
    .options button:hover {background:var(--raised);}
    .options button:focus-visible,.language:focus-visible {outline:2px solid #22607e;outline-offset:-3px;}
    .options span {width:16px;}
    /* Five 44px choices fit a 240px-high viewport without scrolling. */
    @media (max-height:281px) {strong {display:none;}}
</style>

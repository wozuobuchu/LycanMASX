<script lang="ts">
    import { tick, untrack } from 'svelte';
    import { roles, type RoleId } from '../../data/catalog';
    import RoleDetail from '../RoleDetail.svelte';
    import SectionTitle from '../components/SectionTitle.svelte';
    import CharacterNavigator from './CharacterNavigator.svelte';
    import CharacterStage from './CharacterStage.svelte';
    import { roleTone } from './palette';

    let { start, onclose }: {start: RoleId; onclose: () => void} = $props();
    const keys = Object.keys(roles) as RoleId[];
    let role = $state<RoleId>(untrack(() => start));
    let direction = $state(-1);
    let dialog: HTMLDialogElement;
    let copy: HTMLElement;
    let touch: Touch | undefined;

    export function open(button: HTMLButtonElement) {
        role = start;
        button.focus({preventScroll:true});
        dialog.classList.toggle('keep-scrollbar-gutter', innerWidth > document.documentElement.clientWidth);
        dialog.showModal();
        copy.scrollTop = 0;
    }
    async function choose(key: RoleId, delta = keys.indexOf(key) - keys.indexOf(role)) {
        direction = Math.sign(delta);
        const inStrip = document.activeElement?.closest('.thumb');
        role = key;
        await tick();
        if (!dialog?.open) return;
        copy.scrollTop = 0;
        if (inStrip) dialog.querySelector<HTMLButtonElement>('.thumb[aria-current]')?.focus({preventScroll:true});
    }
    function step(delta:number) {
        choose(keys[(keys.indexOf(role)+keys.length+delta)%keys.length],delta);
    }
    function keydown(e: KeyboardEvent) {
        if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            step(e.key === 'ArrowLeft' ? -1 : 1);
        }
        if (e.key === 'Tab') {
            const first = dialog.querySelector('button');
            const last = dialog.querySelector<HTMLButtonElement>('.thumb[aria-current]');
            if (e.shiftKey && document.activeElement === first) {
                e.preventDefault();
                last?.focus();
            } else if (!e.shiftKey && document.activeElement === last) {
                e.preventDefault();
                first?.focus();
            }
        }
    }
    function swipe(end:Touch){
        const from = touch;
        touch = undefined;
        if (!from || from.identifier !== end.identifier) return;
        const dx = end.clientX - from.clientX;
        if (Math.abs(dx) > Math.max(54, 2*Math.abs(end.clientY-from.clientY))) step(dx > 0 ? -1 : 1);
    }
</script>

<dialog class="catalog-detail gallery" closedby="any" aria-label={roles[role].name} style:--tint={roleTone[role]} style:--arrival={direction * 14 + 'px'}
    bind:this={dialog} onkeydown={keydown} onclose={() => {if (!dialog.open) onclose();}}>
    <header>
        {#key role}<SectionTitle title={roles[role].name} english="CHARACTER"/>{/key}
        <button class="close" aria-label="关闭角色详情" onclick={() => dialog.close()}></button>
    </header>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard scrolling of the skill list.) -->
    <section class="folio" tabindex="0" aria-label="角色详情" bind:this={copy}
        ontouchstart={e => touch=e.touches.length === 1 ? e.touches[0] : undefined} ontouchend={e => swipe(e.changedTouches[0])}>
        <CharacterStage {role}/>
        <div class="lore" aria-live="polite">
            <RoleDetail {role} gallery/>
        </div>
    </section>
    <div class="navigator">
        <CharacterNavigator {keys} {role} {choose} {step}/>
    </div>
</dialog>

<style>
    dialog.gallery {
        --sheet-width:1200px; --size:clamp(58px,6.3vw,90px); --gap:clamp(5px,1vw,14px);
        --side:clamp(22px,4vw,56px); --bottom:calc(1.08 * var(--size) + 90px);
        height:min(720px,calc(100dvh - 32px)); isolation:isolate;
        border:0; background:linear-gradient(90deg,#08142166,#070f18a8 49%,#040c13f2 49%,#061018ec),
            url('../../../assets/backgrounds/archive.webp') 25% 50% / cover,#081723;
        box-shadow:0 0 80px #0006;
    }
    dialog.gallery::backdrop {background:#01070ce8;}
    dialog.gallery::before {
        content:''; position:absolute; z-index:-1; inset:0 0 0 49%;
        border-block:2px solid #7da3ae66; border-left:1px solid #7da3ae24;
        background:radial-gradient(ellipse at 26% 0,#beeaff08,transparent 66%);
    }
    header {margin-left:49%; padding:26px 0 16px var(--side); display:flex; align-items:start; justify-content:space-between; gap:8px;}
    button.close {width:64px; height:64px; margin-top:-24px;}
    .close:focus-visible {outline-offset:-4px;}
    .close::before {content:''; width:25px; border-top:3px solid currentColor; transform:skew(-26deg);}
    .folio {flex:1; min-height:0; margin:0 10px var(--bottom) 49%; overflow-y:auto; overscroll-behavior:contain; scrollbar-width:thin;}
    .folio:focus-visible {outline-offset:-2px;}
    .lore { padding:0 var(--side) 8px; overflow-wrap:anywhere; }
    .navigator {
        position:absolute; bottom:24px; right:9%; width:calc(var(--size)*5 + var(--gap)*4 + 8px);
    }
    @media(max-height:620px),(max-width:880px) {
        dialog.gallery { --size:clamp(46px,6vw,66px); --bottom:calc(var(--size)*1.08 + 28px); --side:22px; --title-size:23px; }
        .navigator {bottom:9px; right:20px; width:min(51%,calc(5 * var(--size) + var(--gap)*4 + 110px));}
        header {padding-block:12px;}
        button.close {width:48px; height:48px; margin-top:-10px;}
    }
    @media(max-width:700px) {
        dialog.gallery { --size:clamp(48px,13vw,66px); --side:16px; --title-size:22px; background-position:42% center; }
        dialog.gallery::before {inset:0; background:#040c13a8;}
        header {margin:0; background:#08121dec; padding-block:10px 8px; align-items:center;}
        button.close {margin:0;}
        .folio {margin:0 0 var(--bottom);}
        .navigator {width:auto; right:10px; left:10px;}
        .lore { padding-block:12px; background:#050e17ec; position:relative; }
    }
    @media(prefers-reduced-motion:no-preference) {
        header :global(.section-title) { animation:arrive .24s ease-out; }
        @keyframes arrive { from {opacity:.15; translate:var(--arrival) 0;} }
    }
</style>

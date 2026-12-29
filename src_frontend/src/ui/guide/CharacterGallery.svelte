<script lang="ts">
    import { t } from '../../i18n/ui.ts';
    import { tick, untrack, type Snippet } from 'svelte';
    import { roleIndex, roles, type RoleId } from '../catalog.ts';
    import RoleDetail from '../RoleDetail.svelte';
    import GameGlyph from '../GameGlyph.svelte';
    import SectionTitle from '../components/SectionTitle.svelte';
    import CharacterNavigator from './CharacterNavigator.svelte';
    import ArchiveScene from '../scenes/ArchiveScene.svelte';
    import CharacterStage from './CharacterStage.svelte';
    import { roleTone } from './palette';

    let { start, onclose, card }: {start: RoleId; onclose: () => void; card?: Snippet} = $props();
    const {keys, id, byId} = roleIndex;
    let role = $state<RoleId>(untrack(() => start));
    let direction = $state(-1);
    let dialog: HTMLDialogElement;
    let copy = $state<HTMLElement>();
    let touch: Touch | undefined;

    export function open(button: HTMLButtonElement) {
        role = start;
        button.focus({preventScroll:true});
        dialog.classList.toggle('keep-scrollbar-gutter', innerWidth > document.documentElement.clientWidth);
        dialog.showModal();
        if (copy) copy.scrollTop = 0;
    }
    async function choose(key: RoleId, delta = id[key] - id[role]) {
        direction = Math.sign(delta);
        const reading = document.activeElement === copy;
        const inStrip = document.activeElement?.closest('.thumb');
        role = key;
        await tick();
        if (!dialog?.open || !copy) return;
        copy.scrollTop = 0;
        if (reading) copy.focus({preventScroll:true});
        if (inStrip) dialog.querySelector<HTMLButtonElement>('.thumb[aria-current]')?.focus({preventScroll:true});
    }
    function step(delta:number) {
        const next = (id[role] - 1 + keys.length + delta) % keys.length + 1;
        choose(byId[next]!,delta);
    }
    function keydown(e: KeyboardEvent) {
        if (e.ctrlKey || e.altKey || e.metaKey || e.isComposing) return;
        if (card && e.key !== 'Tab') return;
        if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
            e.preventDefault();
            step(e.key === 'ArrowLeft' ? -1 : 1);
        }
        if (e.key === 'Tab') {
            const first = dialog.querySelector('button');
            const last = card ? dialog.querySelector<HTMLButtonElement>('.lock-toggle') ?? copy : dialog.querySelector<HTMLButtonElement>('.thumb[aria-current]');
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
        if (card || !from || from.identifier !== end.identifier) return;
        const dx = end.clientX - from.clientX;
        if (Math.abs(dx) > Math.max(54, 2*Math.abs(end.clientY-from.clientY))) step(dx > 0 ? -1 : 1);
    }
</script>

<dialog class={['catalog-detail gallery', { single: !!card }]} closedby="any" aria-label={roles[role].name}
    style:--tint={roleTone[role]} style:--arrival={direction * 14 + 'px'}
    bind:this={dialog} onkeydown={keydown} onclose={() => {if (!dialog.open) onclose();}}>
    <div class="backdrop"><ArchiveScene view="gallery"/></div>
    <header>
        {#key role}<SectionTitle title={roles[role].name} english="CHARACTER"/>{/key}
        <button class="close" aria-label={t('closeRoleDetails')} onclick={() => dialog.close()}><GameGlyph name="close" size={26}/></button>
    </header>
    <!-- A pending native scroll must finish on the old role's reading pane. -->
    {#key role}
        <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard scrolling of the skill list.) -->
        <section class="folio" tabindex="0" aria-label={t('roleDetails')} bind:this={copy}
            ontouchstart={e => touch=e.touches.length === 1 ? e.touches[0] : undefined} ontouchend={e => swipe(e.changedTouches[0])}>
            <CharacterStage {role}/>
            <div class="lore" aria-live="polite">
                <RoleDetail {role} showBrief={!card}/>
            </div>
        </section>
    {/key}
    {#if card}
        <footer>{@render card()}</footer>
    {:else}
        <div class="navigator"><CharacterNavigator {keys} {role} {choose} {step}/></div>
    {/if}
</dialog>

<style>
    dialog.gallery {
        --sheet-width:1200px; --size:clamp(58px,6.3vw,90px); --gap:clamp(5px,1vw,14px);
        --side:clamp(22px,4vw,56px); --bottom:calc(1.08 * var(--size) + 90px);
        height:min(720px,calc(100dvh - 32px)); isolation:isolate; overflow:visible;
        border:0; background:var(--sheet);
        box-shadow:0 0 0 1px var(--hairline),var(--shadow);
    }
    dialog.gallery::backdrop {background:var(--scrim);}
    .backdrop {position:absolute; inset:0; z-index:-2; overflow:hidden; pointer-events:none;}
    dialog.gallery::before {
        content:''; position:absolute; z-index:-1; inset:0 0 0 49%;
        border-block:1px solid var(--hairline); border-left:1px solid var(--hairline);
        background:linear-gradient(145deg,transparent 72%,#ffffff35 72.2%,transparent 94%),var(--role-wash),var(--sheet);
    }
    header {background:var(--veil); margin-left:49%; padding:26px 0 16px var(--side); display:flex; align-items:start; justify-content:space-between; gap:8px;}
    header :global(.section-title) {flex:1; min-width:0;}
    header :global(.section-title small) {color:inherit;}
    header :global(h2) {width:100%; container-type:inline-size; line-height:1.3;}
    header :global(.caption-frame) {font-size:min(1em,8cqi);}
    @container (width < 230px) {
        header :global(.caption-frame) {font-size:19px; --caption-height:2lh;}
    }
    dialog.gallery button.close {background:#bbe0ec0b;border:0;color:var(--accent);padding:0;}
    dialog.gallery button.close:hover {background:var(--item-selected);}
    button.close {flex-shrink:0; width:64px; height:64px; margin-top:-24px;}
    .close:focus-visible {outline-offset:-4px;}
    .folio {touch-action:pan-y pinch-zoom; flex:1; min-height:0; margin:0 10px var(--bottom) 49%; overflow-y:auto; overscroll-behavior:contain; scrollbar-width:thin;}
    .folio:focus-visible {outline-offset:-2px;}
    .lore { padding:0 var(--side) 8px; overflow-wrap:anywhere; }
    .navigator {
        position:absolute; bottom:24px; left:calc(49% + var(--side)); right:var(--side);
    }
    @media(width > 700px) {
        dialog.gallery {max-height:63vw;}
    }
    @media(max-height:620px),(max-width:880px) {
        dialog.gallery { --size:clamp(46px,6vw,66px); --bottom:calc(var(--size)*1.08 + 28px); --side:22px; --title-size:23px; }
        .navigator {bottom:9px;}
        header {padding-block:12px;}
        button.close {width:48px; height:48px; margin-top:-10px;}
    }
    @media(max-width:700px) {
        dialog.gallery { --size:clamp(48px,13vw,66px); --side:16px; --title-size:22px; }
        dialog.gallery::before {inset:0; background:var(--role-wash),var(--sheet);}
        header {margin:0; background:var(--veil); padding-block:10px 8px; align-items:center;}
        button.close {margin:0;}
        .folio {margin:0 0 var(--bottom);}
        .navigator {inset-inline:10px;}
        .lore { padding-block:12px; background:var(--glass); position:relative; }
    }
    dialog.gallery.single {--bottom:8px;}
    footer {
        display:flex;align-items:center;justify-content:space-between;gap:6px;
        margin-left:49%;padding:10px var(--side);background:var(--veil);flex:none;
    }
    @media(max-width:700px) {footer {margin:0;}}
    @media(prefers-reduced-motion:no-preference) {
        header :global(.section-title) { animation:arrive .24s ease-out; }
        @keyframes arrive { from {opacity:.15; translate:var(--arrival) 0;} }
    }
</style>

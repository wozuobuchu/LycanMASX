<script lang="ts">
    import Caption from '../components/Caption.svelte';
    import { t } from '../../i18n/ui.ts';
    import type { Snippet } from 'svelte';
    import { getOverlays } from '../overlays';
    let { count, children }: { count: number; children: Snippet } = $props();
    const id = $props.id();
    let trigger: HTMLButtonElement;
    let box: HTMLDivElement;
    let pinned = $state(false), preview = $state(false), up = $state(false);
    const expanded = $derived(count > 0 && (pinned || preview));

    function close() {
        preview = pinned = false;
    }
    function fitList() {
        // On short screens the room controls can take up most of the viewport.
        // Put the list on the side with more space and scroll just its contents.
        const bounds = trigger.getBoundingClientRect();
        const below = innerHeight - bounds.bottom - 12;
        const above = bounds.top - 64;
        up = below < 220 && above > below;
        box.style.setProperty('--available', Math.max(100, up ? above : below) + 'px');
    }
    const overlays = getOverlays();
    $effect(()=>{
        if (expanded) return overlays.show('audience',{
            element:box,
            outside:close,
            escape:()=>{
                if (box.contains(document.activeElement)) trigger.focus({preventScroll:true});
                close();
            },
        });
    });
    $effect(()=>{if (!count) close();});
    $effect(()=>{
        if (!expanded) return;
        fitList();
        window.addEventListener('resize', fitList);
        window.addEventListener('scroll', fitList, {passive:true});
        return ()=>{
            window.removeEventListener('resize', fitList);
            window.removeEventListener('scroll', fitList);
        };
    });
</script>

<div role="group" aria-label={t('spectators')} class={['audience', { up }]} bind:this={box}
    onpointerenter={e=>{if(e.pointerType==='mouse') preview=true;}}
    onpointerleave={()=>{if(!box.querySelector(':popover-open') && !box.querySelector('.watchers:focus-within')) preview=false;}}
    onfocusout={e=>{if(!box.contains(e.relatedTarget as Node) && !box.querySelector(':popover-open')) close();}}>
    <span id="{id}-count" hidden>{t('spectatorsCount', {count})}</span>
    <button class="spectators" aria-label={t('spectator')} aria-describedby="{id}-count" aria-controls={id} aria-expanded={expanded} disabled={!count} bind:this={trigger}
        onclick={()=>{if(pinned) close();else pinned=true;}}><Caption id="spectator"/><b>{count}</b><span aria-hidden="true">{pinned?'−':'＋'}</span></button>
    <div class="watchers" {id} hidden={!expanded}>
        {@render children()}
    </div>
</div>

<style>
    .audience {flex:none;}
    .audience .spectators {gap:7px;border:none;font-size:13px;background:var(--veil),var(--control);min-width:106px;min-height:44px;}
    .spectators b {min-width:2ch;font-variant-numeric:tabular-nums;}
    .watchers {
        position:absolute;top:100%;right:0;width:min(384px,86vw);max-height:min(var(--available,52dvh),420px);
        overflow-y:auto;overscroll-behavior:contain;padding:9px;background:var(--sheet);
        border-block:1px solid var(--control-line);box-shadow:var(--shadow);
        transform-origin:top right;scrollbar-width:thin;
    }
    .audience.up .watchers {top:auto;bottom:100%;transform-origin:bottom right;}
    @container table (min-width:900px) {
        /* Keep the entire roster usable beside a pinned chat. */
        .watchers {left:0;right:auto;transform-origin:top left;}
        .audience.up .watchers {transform-origin:bottom left;}
    }
    .watchers[hidden] {display:none;}
    @media(prefers-reduced-motion:no-preference) {
        .watchers {animation:open .23s ease-out;}
        @keyframes open {from {opacity:0;transform:translateY(-6px) scale(.92);}}
    }
</style>

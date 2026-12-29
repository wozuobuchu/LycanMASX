<script lang="ts">
    import Caption from './components/Caption.svelte';
    import type { Announcement } from './judge-playback';
    import GameGlyph from './GameGlyph.svelte';
    let {item}: {item: Announcement | null} = $props();

    function fitMessage(body: HTMLElement) {
        // A language switch changes the message without changing the playback item or slot.
        if (!item?.text) return;
        const observer = new ResizeObserver(() => {
            body.style.fontSize = '';
            let size = parseFloat(getComputedStyle(body).fontSize);
            while (size > 11 && body.scrollHeight > body.clientHeight + 1) {
                body.style.fontSize = Math.max(11, --size) + 'px';
            }
        });
        // Watch the fixed banner, not the text whose height changes while fitting.
        observer.observe(body.parentElement!);
        return () => observer.disconnect();
    }
</script>

<div class="judge-slot" role="status" aria-live="polite" aria-atomic="true">
    {#if item}
        {#key item}
            <div class="bulletin" data-motion={item.motion} data-stream={item.stream} data-seq={item.seq}>
                <svg class="fracture" viewBox="0 0 600 72" preserveAspectRatio="none" aria-hidden="true">
                    <path fill="currentColor" opacity=".22" d="M0 0H116L34 26 16 72H0ZM443 72 593 2 553 66Z"/>
                    <path fill="currentColor" opacity=".16" d="M0 0 78 72H33ZM533 0 600 10 501 52Z"/>
                    <path fill="none" stroke="currentColor" stroke-width=".8" opacity=".8" d="M2 0 31 27 110 0M31 27 18 72M465 72 599 0 562 47 600 49M511 0 539 32 514 67"/>
                    <path fill="#fafdfc" d="M0 1H198L27 3ZM374 68 554 65 543 68ZM13 27 30 26 32 16 33 26 51 27 32 28 30 36 30 28Z"/>
                </svg>
                <div class="caption">
                    <GameGlyph name={item.glyph} size={15}/>
                    <Caption widest id={item.stream==='private' ? 'privateOnlyYou' : 'judgeBulletin'}/>
                </div>
                <strong {@attach fitMessage}>{item.text}</strong>
            </div>
        {/key}
    {/if}
</div>

<style>
    .judge-slot {pointer-events:none;user-select:none;}
    .bulletin {
        --shine:#cee6e2;--shade:#41636a;
        position:relative;width:100%;height:100%;display:flex;flex-direction:column;align-items:start;justify-content:center;
        isolation:isolate;color:var(--shine);padding:2px 11% 4px 9%;
        background:linear-gradient(100deg,color-mix(in srgb,var(--shade) 90%,transparent),#172632ed 55%,#334550ba),
            var(--dots);
        clip-path:polygon(0 0,100% 0,94% 67%,97% 69%,91% 94%,4% 100%);
    }
    [data-motion=night] {--shade:#565877;--shine:#e0defa;}
    [data-motion=sunrise],[data-motion=end],[data-motion=badge] {--shade:#7c584d;--shine:#ffe1c6;}
    [data-motion=out],[data-motion=duel],[data-motion=burst],[data-motion=shot] {--shade:#80425b;--shine:#ffc3d4;}
    .fracture {position:absolute;inset:0;width:100%;height:100%;z-index:-1;}
    .caption {flex:none;display:flex;align-items:center;gap:6px;letter-spacing:.14em;font-size:12px;line-height:15px;white-space:nowrap;}
    strong {width:100%;overflow:hidden;font:600 clamp(14px,1.5cqw,18px)/1.18 var(--title-font);color:#f5fcfa;overflow-wrap:anywhere;text-wrap:balance;}
    [data-stream=private] {--shine:#ffd2e2;--shade:#674359;}
    [data-stream=private] strong {font-size:14px;}
    @container table (width < 900px) {
        strong {font-size:16px;}
        .caption {font-size:10px;}
        [data-stream=private] strong {font-size:12px;line-height:1.2;}
    }
    @media(max-height:680px) {
        .caption {font-size:10px;}
    }
    @media(prefers-reduced-motion:no-preference) {
        .bulletin {animation:appear .32s ease-out both;}
        @keyframes appear {from {opacity:.15;translate:-10px 0;}}
    }
</style>

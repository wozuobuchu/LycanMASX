<script lang="ts">
    import type { Announcement } from './judge-playback';
    import GameGlyph from './GameGlyph.svelte';
    let {item}: {item: Announcement | null} = $props();
</script>

<div class="judge-slot" role="status" aria-live="polite" aria-atomic="true">
    {#if item}
        {#key item}
            <div class="bulletin" data-motion={item.motion} data-stream={item.stream} data-seq={item.seq}>
                {#if item.stream==='public'}
                    {#each ['left','right'] as side}
                        <svg class="winglet" class:right={side==='right'} viewBox="0 0 144 78" fill="currentColor" aria-hidden="true">
                            <path opacity=".22" d="M143 8 3 0 36 18 14 14 117 72 86 67 124 77 143 65Z"/>
                            <path opacity=".7" d="m140 29-109-7 30 9 65 6 17 9-30 4 28 6 M128 12l-32-8 38 18Z"/>
                            <path opacity=".34" d="M139 25 44 5l14 10 71 18ZM128 52 21 32l57 23 32 3Z"/>
                            <path d="m137 12-105-9 55 12m53 41-31 8-71-26 39 21m42 8 24 10M138 45 1 20" fill="none" stroke="currentColor" stroke-width=".8"/>
                            <path d="m56 46 3 6 6 3-6 2-3 7-2-7-7-2 7-3Z"/>
                        </svg>
                    {/each}
                {/if}
                <div class="dispatch">
                    <div class="caption">
                        <GameGlyph name={item.glyph} size={15}/>
                        {item.stream==='private' ? '私有知识　·　仅你可见' : '法官播报'}
                    </div>
                    <strong class:long={item.text.length>18} class:dense={item.text.length>32}>{item.text}</strong>
                </div>
            </div>
        {/key}
    {/if}
</div>

<style>
    .judge-slot {pointer-events:none;user-select:none;display:grid;place-items:center;}
    .bulletin {
        --shine:#92eaf9; --glass:#173447;
        position:relative; width:100%; height:100%; display:grid; place-items:center; isolation:isolate; color:var(--shine);
    }
    [data-motion=night] {--shine:#bccfff;--glass:#233059;}
    [data-motion=sunrise],[data-motion=end],[data-motion=badge] {--shine:#ffda98;--glass:#533445;}
    [data-motion=out],[data-motion=duel],[data-motion=burst],[data-motion=shot] {--shine:#ff97b0;--glass:#581b35;}
    .bulletin::before {
        content:""; position:absolute; z-index:-1; inset:0;
        background:linear-gradient(90deg,transparent,var(--glass) 22%,#0b1628 50%,var(--glass) 78%,transparent);
        clip-path:polygon(2% 14%,39% 9%,50% 0,61% 9%,98% 14%,88% 42%,96% 53%,73% 91%,57% 91%,50% 100%,43% 91%,27% 91%,4% 53%,12% 42%);
    }
    .winglet {position:absolute; width:25%; height:100%; left:0; top:0; transform-origin:right center;}
    .winglet.right {left:auto;right:0;scale:-1 1;transform-origin:center;}
    .dispatch {display:grid;place-content:center;justify-items:center;text-align:center;width:63%;height:84%;position:relative;}
    .dispatch::before,.dispatch::after {content:"";position:absolute;inset:0 0 auto;height:1px;
        background:linear-gradient(90deg,transparent,currentColor 25%,transparent 50%,currentColor 75%,transparent);}
    .dispatch::after {top:auto;bottom:0;}
    .caption {display:flex;align-items:center;gap:7px;letter-spacing:.24em;font-size:11px;font-weight:600;}
    strong {font:700 clamp(19px,2.35cqw,28px)/1.18 var(--title-font);letter-spacing:.04em;color:#f4fcff;text-wrap:balance;}
    strong.long {font-size:16px;}
    strong.dense {font-size:13px;}
    .bulletin:has(.long) .winglet {width:13%;}
    .bulletin:has(.long) .dispatch {width:78%;}
    [data-stream=private] {--shine:#ffbad3;--glass:#45293f;background:linear-gradient(105deg,var(--glass),#111a2a);border-top:2px solid currentColor;}
    [data-stream=private]::before {display:none;}
    [data-stream=private] .dispatch {width:94%;padding:5px 2px;height:100%;}
    [data-stream=private] strong {font-size:14px;}
    @container table (width < 900px) {
        strong {font-size:16px;}
        .caption {font-size:10px;letter-spacing:.12em;}
        .dispatch {width:74%;}
        .winglet {width:16%;}
        strong.long {font-size:13px;}
        strong.dense {font-size:12px;}
        .bulletin:has(.long) .dispatch {width:93%;}
        .bulletin:has(.long) .winglet,.bulletin:has(.dense) .caption {display:none;}
    }
    @media(max-height:680px) {
        strong {font-size:16px;}
        strong.long {font-size:13px;}
        .caption {font-size:10px;}
    }
    @media(prefers-reduced-motion:no-preference) {
        .bulletin {animation:proclaim 2s ease-out both;}
        .winglet {animation:join .42s cubic-bezier(.17,.72,.35,1) both;}
        .dispatch::before,.dispatch::after {animation:draw .5s ease both;}
        @keyframes proclaim {0% {opacity:.16;transform:translateY(-4px);} 14%,100% {opacity:1;transform:none;}}
        @keyframes join {from {opacity:0;transform:scaleX(.46);}}
        @keyframes draw {from {transform:scaleX(0);}}
    }
</style>

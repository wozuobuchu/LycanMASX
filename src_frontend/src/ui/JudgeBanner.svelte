<script lang="ts">
    import type { Announcement } from './judge-playback';
    import { cardBack } from '../data/game-art';
    import RoleCardArt from './RoleCardArt.svelte';
    import GameGlyph from './GameGlyph.svelte';
    let {item}: {item: Announcement | null} = $props();
</script>

<div class="judge-slot" role="status" aria-live="polite" aria-atomic="true">
    {#if item}
        {#key item}
            <div class="bulletin" data-motion={item.motion} data-stream={item.stream} data-seq={item.seq}>
                <div class="mirror-face">
                    <div class="illustration" aria-hidden="true">
                        {#if item.motion === 'reveal' && item.role}
                            <div class="flip"><img class="back" src={cardBack} alt=""/><div class="front"><RoleCardArt role={item.role} emblemFallback/></div></div>
                        {:else if item.motion === 'duel'}
                            <svg viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linejoin="round">
                                <g class="blade"><path d="M8 5 15 8 33 29 29 33 9 12ZM26 34 35 25m-4 7 8 8"/></g>
                                <g class="blade other"><path d="m40 5-7 3-18 21 4 4 20-21ZM13 25l9 9m-5-2-8 8"/></g>
                            </svg>
                        {:else if item.motion === 'end'}
                            <div class="gather">{#each [0,1,2] as i}<img src={cardBack} alt="" style:--spread={(i-1)*25+'deg'}/>{/each}</div>
                        {:else if item.motion === 'out'}
                            <span class="seat-stamp">{String(item.seats[0] ?? '').padStart(2,'0')}</span>
                        {:else}
                            <span class="symbol"><GameGlyph name={item.glyph} size={34}/></span>
                        {/if}
                    </div>
                    <div class="copy" class:long={item.text.length>32}>
                        <div class="caption"><span>{item.stream === 'private' ? '私有知识' : '法官播报'}</span>
                            {#if item.stream === 'private'} <span class="audience">仅你可见</span>{/if}
                        </div>
                        <strong>{item.text}</strong>
                    </div>
                </div>
            </div>
        {/key}
    {/if}
</div>

<style>
    .judge-slot { grid-area:1 / 1; place-self:center; z-index:1; width:min(480px,calc(100% - 64px)); min-width:0; pointer-events:none; }
    .bulletin {
        --ink:#e8faff; --accent:#88edff; --paper:#142c3e; --tint:#0b1b26;
        position:relative; isolation:isolate; margin-block:10px 13px;
        filter:drop-shadow(0 3px 3px #21162455); animation:arrive .24s ease-out both;
    }
    .bulletin::before,.bulletin::after {
        content:''; position:absolute; z-index:-1; inset:12% auto auto -10px; width:45px; height:88%;
        background:linear-gradient(112deg,var(--accent),transparent); clip-path:polygon(0 24%,90% 0,0 98%,24% 56%);
    }
    .bulletin::after {inset:0 -10px auto auto; transform:rotate(180deg);}
    .mirror-face {
        position:relative; isolation:isolate; overflow:hidden; display:flex; align-items:center;
        gap:16px; min-height:78px; padding:10px 22px 10px 18px; color:var(--ink);
        border:1px solid color-mix(in srgb,var(--accent) 65%,var(--paper)); clip-path:var(--cut);
        background:linear-gradient(108deg,var(--paper),color-mix(in srgb,var(--paper) 37%,#071321) 61%,var(--paper));
    }
    .mirror-face::before {
        content:''; position:absolute; z-index:-1; inset:4px 5px; border-block:1px solid color-mix(in srgb,var(--accent) 38%,transparent);
        animation:rule-draw .42s ease-out both;
    }
    .mirror-face::after {
        content:''; position:absolute; z-index:-1; width:88px; height:88px; right:-13px; bottom:-53px; border-radius:50%;
        color:var(--accent); opacity:.17; border:1px solid currentColor; outline:1px solid currentColor; outline-offset:4px;
        box-shadow:0 0 0 9px var(--paper),0 0 0 10px currentColor,0 0 0 16px var(--paper),0 0 0 17px currentColor;
        background:repeating-linear-gradient(-52deg,transparent 0 3px,currentColor 3px 4px);
    }
    .illustration {
        position:relative; flex:none; width:52px; height:52px; display:grid; place-items:center; perspective:220px;
        color:var(--tint); clip-path:polygon(50% 0,100% 25%,100% 75%,50% 100%,0 75%,0 25%); background:radial-gradient(circle at 28% 20%,var(--accent),var(--ink) 90%);
        border:2px solid var(--paper); outline:1px solid var(--accent);
    }
    .illustration::before { content:''; position:absolute; inset:3px; border-radius:inherit; border:1px solid currentColor; opacity:.3; }
    .illustration > svg { width:38px; height:38px; }
    .symbol { display:grid; place-items:center; animation:imprint .55s ease-out both; }
    .copy { flex:1; min-width:0; }
    .caption { display:flex; gap:8px; align-items:center; color:var(--accent); font:650 11px/1.25 system-ui,sans-serif; letter-spacing:.12em; }
    .caption::after { content:''; width:32px; height:1px; background:linear-gradient(to right,var(--accent),transparent); opacity:.6; }
    .audience { font-weight:500; letter-spacing:.04em; }
    .copy strong { text-wrap:balance; display:block; margin-top:4px; font:600 clamp(20px,1.8vw,26px)/1.22 var(--title-font); overflow-wrap:anywhere; }
    .copy.long strong { font-size:18px; }
    [data-motion="night"] { --ink:#e8f4ff; --accent:#9ebeff; --paper:#152245; --tint:#0c2043; }
    [data-motion="night"] .symbol { animation:rise .9s ease-out both; }
    [data-motion="sunrise"] { --ink:#fff6e5; --accent:#ffc584; --paper:#45282c; --tint:#462421; }
    [data-motion="sunrise"] .mirror-face::after { animation:light 1.1s ease-out both; }
    [data-motion="sunrise"] .symbol { animation:rise .75s ease-out both; }
    [data-motion="out"],[data-motion="burst"],[data-motion="shot"] { --ink:#ffedea; --accent:#ff9cb3; --paper:#421827; --tint:#43071d; }
    .seat-stamp { border:2px solid currentColor; outline:1px solid currentColor; outline-offset:2px; border-radius:50%;
        width:31px; height:31px; display:grid; place-items:center; font:700 16px ui-monospace,monospace; animation:fade-stamp 1.5s both; }
    .flip,.gather { position:relative; width:30px; height:45px; }
    .flip { transform-style:preserve-3d; animation:flip .85s cubic-bezier(.3,.05,.2,1) both; }
    .flip > *,.gather img { position:absolute; inset:0; width:100%; height:100%; }
    .flip > * { backface-visibility:hidden; }
    .back { transform:rotateY(180deg); }
    .gather img { transform-origin:center 95%; animation:gather .85s ease-in-out both; }
    .blade { transform-origin:center; animation:cross .6s ease-out both; --from:-14px; }
    .blade.other { --from:14px; }
    [data-motion="shot"] .illustration::after { content:''; position:absolute; left:0; top:50%; width:105%; height:2px;
        background:currentColor; animation:trace .8s ease-out both; }
    [data-motion="burst"] .illustration::after,[data-motion="knowledge"] .illustration::after {
        content:''; position:absolute; inset:6px 3px; border:2px solid currentColor; border-radius:50%; animation:ripple .85s ease-out both; }
    [data-motion="knowledge"] { --ink:#ddfff9; --accent:#85ffe3; --paper:#0b393a; --tint:#0c332d; }
    [data-motion="knowledge"] .symbol { animation:discover .8s ease-out both; }
    [data-motion="shield"] .symbol { animation:shield .7s ease-out both; }
    [data-motion="revote"] .symbol { animation:rewind .75s ease-out both; }
    [data-motion="sweep"] .symbol,[data-motion="delay"] .symbol { animation:sweep .85s ease-in-out both; }
    [data-motion="return"] .symbol { animation:returning .75s ease-out both; }
    [data-motion="ballots"] .symbol { animation:unfold .65s ease-out both; }
    [data-motion="verdict"] .symbol,[data-motion="badge"] .symbol { animation:stamp .65s both; }
    [data-motion="transfer"] .symbol { animation:pass .85s ease-out both; }
    [data-motion="discard"] .symbol { animation:lower .85s ease-out both; }
    [data-motion="speech"] .symbol { animation:speak .6s ease-in-out 2 alternate; }
    .bulletin[data-stream=private] .mirror-face {border-block:2px solid var(--accent);}
    .audience {color:#052623; background:var(--accent); padding:3px 8px; font-weight:700;}
    [data-motion=end] .mirror-face {background:linear-gradient(120deg,#321a34,#122536); border-color:#ffe6b0;}
    [data-motion=end] .caption {color:#ffe6b0;}
    @keyframes arrive { from { opacity:0; transform:translateY(5px) scale(.985); } }
    @keyframes rule-draw { from { transform:scaleX(.75); opacity:0; } }
    @keyframes imprint { from { opacity:.2; transform:scale(.65); } }
    @keyframes rise { from { opacity:.1; transform:translateY(17px) rotate(-12deg); } }
    @keyframes light { from { opacity:0; transform:translateY(14px); } }
    @keyframes fade-stamp { 0% { transform:scale(1.3); } 30% { opacity:1; } 100% { opacity:.55; transform:rotate(-9deg); } }
    @keyframes flip { from { transform:rotateY(-180deg); } 20% { transform:rotateY(-168deg); } to { transform:rotateY(0); } }
    @keyframes cross { from { transform:translateX(var(--from)); opacity:.15; } 55% { transform:translateX(0); } 68% { transform:translateY(-2px); } }
    @keyframes trace { 0% { transform:translateX(-50%) scaleX(.05); opacity:0; } 38% { opacity:1; } 90%,100% { transform:translateX(65%) scaleX(.8); opacity:0; } }
    @keyframes ripple { from { opacity:.9; transform:scale(.35); } to { opacity:0; transform:scale(1.5); } }
    @keyframes discover { from { clip-path:inset(48% 0); } to { clip-path:inset(0); } }
    @keyframes shield { from { transform:scaleY(.3); opacity:.3; } 65% { transform:scaleY(1.12); } }
    @keyframes rewind { from { transform:rotate(-160deg) scale(.65); } }
    @keyframes sweep { from { transform:rotate(-70deg); } 65% { transform:rotate(15deg); } }
    @keyframes returning { from { transform:translateX(10px); } 50% { transform:translateX(-7px); } }
    @keyframes unfold { from { transform:rotateX(-80deg); } }
    @keyframes stamp { 0% { transform:translateY(-12px) scale(1.2); opacity:.2; } 65% { transform:translateY(2px) scale(.95); } }
    @keyframes pass { from { transform:translateX(-16px) rotate(-14deg); } to { transform:translateX(3px); } }
    @keyframes lower { to { transform:translateY(4px) rotate(12deg); opacity:.65; } }
    @keyframes speak { to { transform:scaleY(.65); } }
    @keyframes gather { 0%,25% { transform:rotate(var(--spread)); } to { transform:rotate(0); } }
    @container (max-width:600px) {
        .judge-slot { width:calc(100% - 38px); }

        .mirror-face { gap:10px; min-height:65px; padding:9px 13px 9px 11px; }
        .illustration { width:44px; height:44px; }
        .illustration > svg,.symbol :global(svg) { width:29px; height:29px; }
        .copy strong { font-size:clamp(16px,5cqw,20px); }
        .copy.long strong { font-size:16px; }
        .flip,.gather { width:26px; height:39px; }
    }
</style>

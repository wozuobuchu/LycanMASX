<script lang="ts">
    import { FRONTEND_VERSION } from '../../data/version';
    import Logotype from './Logotype.svelte';
    let { enter, active }: { active: boolean; enter: () => void } = $props();
</script>

<section class="cover" inert={!active}>
    <div class="identity">
        <h1 aria-label="狼人杀">
            <Logotype/>
        </h1>
        <div class="wordmark">LYCANMASX</div>
    </div>
    <button id="enter-game" onclick={enter}>
        进入游戏
        <svg viewBox="0 0 32 12" aria-hidden="true"><path fill="currentColor" d="M0 8 24 7 19 1 32 8 23 11 25 9Z"/></svg>
    </button>
    <small>{FRONTEND_VERSION}</small>
</section>

<style>
    .cover {
        position:absolute; inset:0; text-align:center; color:#fff;
        /* Keep the same compositing surface at both ends of the crossfade. */
        will-change:opacity;
    }
    .cover[inert] {visibility:hidden; opacity:0; pointer-events:none;}
    .identity,button,small {position:absolute; left:50%; translate:-50% -50%;}
    .identity {
        top:calc(62dvh - var(--header-height)); width:min(32vw,52dvh,660px);
        filter:drop-shadow(0 2px 3px #172b37) drop-shadow(0 0 14px #162833a1);
    }
    .wordmark {
        display:flex; align-items:center; justify-content:center; gap:4%; margin-top:2.2%;
        font:500 clamp(12px,min(1.13vw,1.84dvh),23px)/1.25 Georgia,serif;
        letter-spacing:.46em; text-indent:.46em; text-shadow:0 1px 3px #102936;
    }
    .wordmark::before,.wordmark::after {
        content:''; width:17%; height:6px; background:linear-gradient(90deg,#dcf8ff21,#fff);
        clip-path:polygon(0 50%,92% 39%,96% 0,100% 50%,96% 100%,92% 61%);
    }
    .wordmark::after {scale:-1 1;}
    button {
        top:calc(84dvh - var(--header-height)); width:clamp(212px,18vw,352px);
        min-height:clamp(48px,6.25dvh,72px); border:1px solid #e8ffffc9; padding:0;
        corner-shape:bevel; border-radius:15px 0; overflow:hidden;
        font:500 clamp(17px,1.24vw,24px)/1.35 var(--title-font); letter-spacing:.35em; text-indent:.35em;
        color:#fff; text-shadow:0 1px 4px #102b38;
        background:linear-gradient(108deg,#d2f5f653,transparent 31% 64%,#ddfefd57),#203b46c9;
        box-shadow:inset 0 0 13px #dbffff1a,0 4px 26px #12273347;
    }
    button::before {
        content:''; position:absolute; inset:0;
        background:radial-gradient(#fff4 .6px,transparent .9px) 0 0 / 4px 4px;
        mask-image:linear-gradient(113deg,#000,transparent 20% 80%,#000);
    }
    button svg {position:absolute; width:12%; right:8%; top:50%; translate:0 -60%;}
    button:is(:hover,:focus-visible) {color:#233e48; text-shadow:none; background-color:#e7f7f6;}
    button:focus-visible {outline-color:#fff; outline-offset:4px;}
    button:active {background-color:#bbd9dc;}
    @supports not (corner-shape:bevel) {
        button {border-radius:0; clip-path:var(--cut);}
        button:focus-visible {outline-color:currentColor; outline-offset:-5px;}
    }
    @media(hover:hover) {
        @supports (corner-shape:bevel) {
            button:hover {border-radius:24px 0 7px 0;}
        }
    }
    small {
        bottom:1dvh; color:#e5f4f5; text-shadow:0 1px 4px #102733;
        font:11px var(--latin); letter-spacing:.18em;
    }
    @media(max-aspect-ratio:7/5) {
        .identity {width:min(45vw,54dvh);}
    }
    @media(max-aspect-ratio:4/5) {
        .identity {width:min(70vw,50dvh,500px); top:calc(60dvh - var(--header-height));}
        .wordmark {font-size:clamp(11px,2.7vw,18px);}
        button {top:calc(80dvh - var(--header-height));}
    }
    @media(max-height:510px) {
        .identity {top:calc(56dvh - var(--header-height)); width:min(65vw,51dvh);}
        button {min-height:44px; width:190px; font-size:16px;}
        small {display:none;}
    }
    @media(prefers-reduced-motion:no-preference) {
        .cover {transition:opacity .4s ease-out;}
        .cover[inert] {transition:opacity .24s,visibility 0s .24s;}
        button {transition:transform .35s ease-out,background-color .24s,color .2s,border-radius .24s;}
        .cover[inert] button {transform:translateY(8px);}
        button svg {transition:transform .25s;}
        button:hover svg {transform:translateX(13%);}
    }
</style>

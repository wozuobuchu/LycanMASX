<script lang="ts">
    import ValleyScene from './ValleyScene.svelte';
    import { periodOf } from '../judge-events';

    let { day, night, subtle, covered }: {
        day?: number; night?: number; subtle: boolean; covered: boolean;
    } = $props();
    const id = $props.id();
    const dusk = $derived(!periodOf({day,night})?.startsWith('day/'));
</script>

<!-- Reflections sit outside the scrolling playfield. Only the time of day reaches the glass. -->
<div class="prism-depth" class:dusk class:subtle class:covered aria-hidden="true">
    {#if !subtle}
        <div class="reflection"><ValleyScene night={dusk}/></div>
    {/if}
    <div class="window-light"></div>
    <svg viewBox="0 0 1440 920" preserveAspectRatio="none" fill="none">
        <defs>
            <linearGradient id="{id}-edge" x2=".93" y2=".37">
                <stop stop-color="currentColor"/><stop offset=".21" stop-color="#daffff" stop-opacity=".2"/>
                <stop offset=".62" stop-color="#cbf6ff" stop-opacity=".05"/><stop offset=".96" stop-color="currentColor"/>
            </linearGradient>
            <linearGradient id="{id}-ice" x2=".87" y2=".42">
                <stop stop-color="currentColor" stop-opacity=".46"/>
                <stop offset=".24" stop-color="#6eaddc" stop-opacity=".13"/><stop offset=".26" stop-color="#acc8d8" stop-opacity=".18"/>
                <stop offset=".6" stop-color="#0b1325" stop-opacity=".05"/><stop offset="1" stop-color="#06162d" stop-opacity=".72"/>
            </linearGradient>
            <linearGradient id="{id}-rose" x2=".24" y2="1">
                <stop stop-color="#380e38" stop-opacity="0"/><stop offset=".78" stop-color="#974160" stop-opacity=".2"/>
                <stop offset="1" stop-color="#ff89aa" stop-opacity=".61"/>
            </linearGradient>
            <path id="{id}-star" d="M0-20 1-2 21 0 1 1 0 15-2 1-26 0-2-1Z" fill="#dbffff"/>
            <path id="{id}-fleck" d="M-1 0 7-25 13 7 4 16Z" fill="url(#{id}-ice)" stroke="url(#{id}-edge)"/>
        </defs>
        <!-- Long dark seams cut the distant panes. -->
        <g stroke="url(#{id}-edge)" opacity=".4" stroke-width="1">
            <path d="M-60 120 179 208 338-20M-20 408 179 208 601-40M122 968 357 604 780 960M1496 604 1224 710 876 934M1000-20 1109 112 1198 405 1495 546M1109 112 1330-30"/>
            <path d="M0 53 207 183 305 41ZM770 0 1109 112 1207 406Z" fill="url(#{id}-ice)"/>
        </g>
        <g class="planes" fill="url(#{id}-ice)" stroke="url(#{id}-edge)" stroke-width="1.3">
            <path d="M-54 790 79 460 380 264 96 564ZM-58 567 62 445-29 192ZM-25 8 172 121 210-18Z"/>
            <path d="M-88 954 102 596 190 493 144 755 17 961Z"/>
            <path d="M134 769 516 560 348 758 48 949ZM-3 967 567 715 595 951Z" fill="url(#{id}-rose)"/>
            <path d="M928-46 1184 210 1419-59ZM1125 65 1240 187 1518 84 1536-28Z"/>
            <path d="M1083 524 1275 198 1504 104ZM1475 162 1329 422 1373 569 1514 475Z"/>
            <path d="M1489 424 1212 778 1359 701ZM1444 604 1096 972 1502 951Z"/>
        </g>
        <g class="drift" stroke="url(#{id}-edge)" fill="url(#{id}-ice)">
            <path d="M-6 317 63 288 42 355ZM1396 372 1428 260 1416 401ZM233 142 278 85 325 78ZM406 868 415 834 499 801Z"/>
            <path d="M75 899 133 802 191 828ZM1070 160 1154 215 1108 139ZM1311 862 1404 758 1398 797Z" fill="url(#{id}-rose)"/>
            {#each [[116,372,35],[372,731,56],[227,762,10],[50,410,-8],[18,605,45],[933,92,29],[1344,461,23],[1214,375,12],[917,759,67],[1411,731,38],[202,93,65],[563,120,38]] as [x,y,r]}
                <use href="#{id}-fleck" transform="translate({x} {y}) rotate({r}) scale(.65)"/>
            {/each}
        </g>
        <g class="spark">
            <path d="M-50 786 79 460 168 401 87 463ZM1376 107 1274 198 1170 375 1280 200Z" fill="currentColor" opacity=".65"/>
            <path d="M15 951 133 767 354 647 147 766Z" fill="#f387b6" opacity=".43"/>
            <use href="#{id}-star" transform="translate(79 460) rotate(-22)"/>
            <use href="#{id}-star" transform="translate(1275 198) rotate(-37)"/>
            <use href="#{id}-star" transform="translate(134 768) scale(.6)"/>
        </g>
    </svg>
</div>

<style>
    .prism-depth {
        position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:-1;contain:strict;
        color:#ffe1bf;background:radial-gradient(ellipse at 73% 3%,#644559,transparent 54%),#081320;
    }
    .prism-depth::before {
        content:'';position:absolute;inset:0;opacity:0;
        background:radial-gradient(ellipse at 79% 6%,#164267,transparent 55%),#07111e;
    }
    .dusk {color:#74dbfa;}
    .dusk::before {opacity:1;}
    .subtle {opacity:.55;}
    .covered {--motion-state:paused;}
    .reflection {
        /* Keep the day/night transition but do not animate a second full-screen copy of the valley. */
        --motion-state:paused;
        position:absolute;inset:0;opacity:.42;
        mask-image:linear-gradient(99deg,#000 1%,#0005 27%,transparent 45%,#0003 56%,#000 97%);
    }
    .window-light {
        position:absolute;inset:-10%;opacity:.57;
        background:linear-gradient(124deg,transparent 16%,#a4d7ff16 16.1%,transparent 27% 64%,#acd5f933 69%,transparent 69.1%),
            repeating-linear-gradient(107deg,#010721 0 1.1%,transparent 1.2% 10%);
        mask-image:linear-gradient(transparent,#000 45%,transparent);
    }
    svg {position:absolute;inset:-2%;width:104%;height:104%;}
    .prism-depth::after {
        content:'';position:absolute;inset:0;
        background:radial-gradient(ellipse at 43% 44%,#081221d1,transparent 67%),linear-gradient(#02061988,transparent 26% 72%,#09102588);
    }
    @media(prefers-reduced-motion:no-preference) {
        .prism-depth {transition:color 1.5s;}
        .prism-depth::before {transition:opacity 1.5s;}
        .planes {animation:swell 17s ease-in-out infinite alternate;}
        .drift {animation:float 11s ease-in-out infinite alternate;}
        .spark {animation:swell 17s ease-in-out infinite alternate,glow 6s ease-in-out infinite alternate;}
        .planes,.drift,.spark {animation-play-state:var(--motion-state,running);}
        @keyframes swell {from {translate:0 0;} to {translate:9px -11px;}}
        @keyframes float {from {translate:-7px 17px;} to {translate:9px -35px;}}
        @keyframes glow {0%,38% {opacity:.23;} 65% {opacity:1;} 85% {opacity:.6;}}
    }
    @media(max-width:700px) {
        svg {inset:0 -21%;width:142%;height:100%;}
        .planes,.spark {animation:none;}
        .drift use:nth-child(even) {display:none;}
        .reflection {opacity:.28;}
    }
</style>

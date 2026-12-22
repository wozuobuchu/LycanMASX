<script lang="ts">
    import { periodOf } from '../judge-events';
    let { day, night, subtle, covered }: {
        day?: number; night?: number; subtle: boolean; covered: boolean;
    } = $props();
    const id = $props.id();
    const dawn = $derived(periodOf({day,night})?.startsWith('day/'));
</script>

<!-- Abstract silvered glass only. The landscape belongs inside the round mirror. -->
<div class={['prism-depth', { dawn, subtle, covered }]} aria-hidden="true">
    <svg viewBox="0 0 1440 920" preserveAspectRatio="none" fill="none">
        <defs>
            <linearGradient id="{id}-silver" x1="0" y1="1" x2=".86" y2=".08">
                <stop stop-color="#c0dadf" stop-opacity=".45"/>
                <stop offset=".22" stop-color="#95b4bc" stop-opacity=".04"/>
                <stop offset=".54" stop-color="#335b72" stop-opacity=".13"/>
                <stop offset=".55" stop-color="#ecf4f1" stop-opacity=".12"/>
                <stop offset=".86" stop-color="#a2caca" stop-opacity=".04"/>
                <stop offset="1" stop-color="#e6f8ff" stop-opacity=".47"/>
            </linearGradient>
            <linearGradient id="{id}-edge" x2=".85" y2=".64">
                <stop stop-color="#edfaf9" stop-opacity=".64"/><stop offset=".38" stop-color="#b1cdd4" stop-opacity=".04"/>
                <stop offset=".66" stop-color="#a0b2b8" stop-opacity=".09"/><stop offset="1" stop-color="#ffe4ec" stop-opacity=".66"/>
            </linearGradient>
            <linearGradient id="{id}-wine" x2=".37" y2="1">
                <stop stop-color="#4f3648" stop-opacity="0"/><stop offset=".8" stop-color="#98425e" stop-opacity=".24"/>
                <stop offset="1" stop-color="#e57898" stop-opacity=".36"/>
            </linearGradient>
            <pattern id="{id}-lace" width="6" height="6" patternUnits="userSpaceOnUse">
                <circle cx="2" cy="2" r=".65" fill="#e0f3f6" opacity=".24"/>
            </pattern>
            <path id="{id}-flake" d="M-7 8 3-10 7 3Z" fill="currentColor"/>
        </defs>
        <g opacity=".44" fill="url(#{id}-silver)">
            <path d="M-88 711 182 416 248-65H-63ZM185 414 261-41H622ZM189 417 502 161 311 589ZM319 598 1024 522 787 1023Z"/>
            <path d="M891-8 1142 275 1535 61 1441-31ZM1149 282 1470 110V706ZM1424 861 962 938 1277 572Z"/>
        </g>
        <path fill="url(#{id}-lace)" d="M0 380 181 416 0 708ZM1073 0H1440L1149 272ZM1024 916 1412 790 1234 916Z"/>
        <g class="planes" stroke="url(#{id}-edge)" stroke-width=".8" fill="url(#{id}-silver)">
            <path d="M-74 230 181 416 93-31ZM-45 734 181 417 25 535ZM-10 828 117 624 260 511 150 735Z"/>
            <path d="M-55 914 269 516 131 787 45 961ZM180 968 274 828 531 767Z"/>
            <path d="M909-24 1236 158 1145 283ZM1239 155 1370-22H1521L1410 66ZM1145 283 1459 74 1295 212Z"/>
            <path d="M1456 176 1327 413 1252 394ZM1522 368 1294 524 1381 630ZM1294 524 1315 607 1093 811Z"/>
            <path fill="url(#{id}-wine)" d="M0 945 153 749 510 960ZM1452 964 1331 446 1184 945Z"/>
        </g>
        {#each [0,1,2] as field}
            <g class="dust" style:--delay={-field * 5.7+'s'}>
                {#each Array(22) as _,i}
                    {const x = $derived((i*167+field*83)%1440)}
                    {const y = $derived((i*i*37+337*field+215)%939)}
                    <path d="M-1 0 0-2 1 0 0 1Z" transform="translate({x} {y}) scale({i%6===0 ? 2.4 : 0.9})"
                        fill={i%5===0?'#ffa2bb':'#cdf8ff'}/>
                {/each}
            </g>
        {/each}
        <g class="glints">
            <path fill="#f1ffff" d="M6 664 181 416 154 226 184 416ZM1290 209 1145 283 1259 204 1157 277ZM1326 413 1446 191 1330 406Z"/>
            <path fill="#ff8fb2" d="M11 856 254 537 114 731 158 668Z"/>
        </g>
        {#each [0,1] as plane}
            <g class={['flakes', { near: plane===1 }]}>
                {#each [[51,647,36],[117,732,89],[92,349,80],[42,281,28],[235,120,42],[270,790,52],[390,831,25],[1094,160,89],[1378,666,37],[1412,714,90],[1366,436,28],[1270,769,42],[1351,233,88],[1236,187,32],[419,132,72],[870,818,65],[922,48,90],[1057,661,14],[270,231,18],[302,680,22],[713,868,26],[1260,491,79],[144,548,95]] as [x,y,a], i}
                    <use href="#{id}-flake" color={(i+plane)%4<2?'#a74666':'#d0ebee'}
                        transform="translate({x+plane*25} {y+plane*43}) rotate({a+plane*55}) scale({plane?1.15:(i%3+1)*.22})"/>
                {/each}
            </g>
        {/each}
    </svg>
</div>

<style>
    .prism-depth {
        position:fixed;inset:0;overflow:hidden;pointer-events:none;z-index:-1;contain:strict;
        background:radial-gradient(ellipse at 3% 42%,#956e7bb5,transparent 45%),
            radial-gradient(ellipse at 90% 15%,#789ca3,transparent 57%),
            linear-gradient(136deg,#587582,var(--canvas) 63%,#556979);
    }
    .prism-depth::before,.prism-depth::after {content:'';position:absolute;inset:0;}
    .prism-depth::before {background:radial-gradient(ellipse at 77% 9%,#ffdfb74d,transparent 67%);opacity:0;}
    .dawn::before {opacity:1;}
    .prism-depth::after {background:linear-gradient(#142e4138 12%,transparent 37% 55%,#162d4029 76%,transparent);}
    .subtle::after {background:linear-gradient(#142e4166 17%,transparent 54%);}
    .covered {--motion-state:paused;}
    svg {position:absolute;inset:-3%;width:106%;height:106%;}
    .dust {opacity:.45;}
    .flakes {opacity:.78;}
    .near {opacity:.36;}
    /* Blur each fleck locally instead of allocating a viewport-sized filter surface. */
    .near use {filter:blur(1.6px);}
    .glints {opacity:.4;}
    @media(prefers-reduced-motion:no-preference) {
        .prism-depth::before {transition:opacity 1.6s;}
        .planes,.glints {animation:float 21s ease-in-out infinite alternate;}
        .glints {animation-name:float,shine;animation-duration:21s,7s;}
        .flakes {animation:drift 14s ease-in-out -5s infinite alternate;}
        .near {animation:drift 20s ease-in-out -12s infinite alternate-reverse;}
        .dust {animation:dust 19s ease-in-out var(--delay) infinite;}
        @keyframes dust {0%,100% {opacity:0;transform:translateY(74px);} 50% {opacity:.8;} 99% {opacity:0;transform:translate(28px,-96px);}}
        .planes,.flakes,.glints,.dust {animation-play-state:var(--motion-state,running);}
        @keyframes float {to {translate:-8px 12px;}}
        @keyframes drift {from {translate:0 32px;}to {translate:28px -80px;}}
        @keyframes shine {0%,37% {opacity:.12;}70% {opacity:.74;}}
    }
    @media(max-width:700px) {
        svg {inset:0 -9%;width:118%;height:100%;}
        .planes,.glints {animation:none;}
        .near,.dust:nth-of-type(even) {display:none;}
    }
</style>

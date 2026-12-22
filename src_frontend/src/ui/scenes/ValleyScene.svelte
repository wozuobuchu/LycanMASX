<script lang="ts">
    let { night }: { night:boolean } = $props();
    const id = $props.id();
    const trees = [[24,348,2.9],[94,329,2.3],[149,317,1.4],[187,312,1.7],[223,317,1.2],
        [275,312,.85],[321,315,.84],[348,297,.55],[758,270,.65],[776,269,.8],[804,282,1.32],
        [849,305,1.76],[893,294,1.14],[936,286,1.6],[973,288,2.2],[1030,300,3.3]];
    const houses = [[525,273,.58],[550,266,.8],[584,263,.49],[603,250,.75],[646,244,.48],[670,241,.66],[731,248,.56],[560,281,.68],[612,276,.86],[660,281,1.1],[713,282,.81]];
</script>

<!-- Day and night occupy the very same plates. Only sky, lights and ink values change. -->
<svg class={['valley', { night }]} viewBox="0 0 1060 440" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
    <defs>
        <linearGradient id="{id}-sky" x2="0" y2="1">
            <stop stop-color="var(--high)"/><stop offset=".63" stop-color="var(--low)"/><stop offset="1" stop-color="var(--far)"/>
        </linearGradient>
        <pattern id="{id}-grain" width="4" height="4" patternUnits="userSpaceOnUse">
            <circle cx="1" cy="1" r=".68" fill="var(--ink-line)"/>
        </pattern>
        <pattern id="{id}-hatch" width="6" height="6" patternUnits="userSpaceOnUse">
            <path d="M0 6 6 0" stroke="#eaf7ff" stroke-width=".65"/>
        </pattern>
        <g id="{id}-pine">
            <path d="M0 0V-60" stroke="currentColor" stroke-width="3"/>
            <path fill="currentColor" d="M0-89Q-3-73-11-66L-4-68Q-10-56-16-53L-6-55Q-10-46-23-38L-10-41Q-18-28-28-25L-16-26-20-22-8-27Q-15-15-32-11L-14-12-19-8-1-13 14-9 12-13 30-11Q18-16 12-26L24-22 19-27 29-25Q19-30 9-42L22-38Q12-44 5-55L14-53Q9-57 4-68L10-65Z"/>
            <path d="m-4-67-6 1m-4 13 10-4m-16 18 12-4m-19 18 12-4m-14 18 14-3" fill="none" stroke="var(--light)" opacity=".45"/>
        </g>
        <g id="{id}-cottage">
            <path d="M0 0v-23l14-15 34 15V0" fill="var(--wall)" stroke="var(--ink-line)" stroke-width="1.4"/>
            <path d="M13-40h11v-5h5v5h9l14 19H24L13-36-4-19Z" fill="var(--ink-line)"/>
            <path d="M-4-20 13-40H39" fill="none" stroke="var(--light)" stroke-width="1.6"/>
            <path d="M11-24v5m-4 6v6m8-6v6m14-7v6m7-6v6" stroke="var(--lamp)" stroke-width="2.8"/>
        </g>
        <path id="{id}-ridge" d="M0 122 78 143 150 115 189 127 242 100 289 137 322 128 384 184 459 155 515 199 559 183 619 207 658 196 743 147 776 150 822 120 870 152 959 76 1060 112V440H0Z"/>
    </defs>
    <rect width="1060" height="440" fill="url(#{id}-sky)"/>
    <g class="stars" fill="var(--light)">
        <path d="m483 74 4-2 1-9 2 9 4 2-4 1-2 7-1-7Zm196 26 5-2 2-10 1 10 5 2-5 1-1 9-2-9ZM391 117l3-2 1-5 2 5 3 2-3 1-2 5-1-5Z"/>
        {#each Array(42) as _,i}
            <circle cx={i*113%1000+30} cy={i*i*17%157+9} r={i%4 ? .8 : 1.45}/>
        {/each}
    </g>
    <g class="orb" transform="translate(574 134)">
        <circle r="64" fill="var(--light)"/>
        <g class="sun" stroke="var(--light)" fill="none" stroke-width="1.4">
            <circle r="77" stroke-dasharray="1 4"/>
            {#each Array(12) as _,i}
                <path d="M0-81V-98L2-84" transform={'rotate('+i*30+')'}/>
            {/each}
        </g>
        <path class="lunar-shadow" fill="var(--high)" d="M-31-56A64 64 0 0 1 49 41A60 60 0 0 1-31-56Z"/>
        <g stroke="var(--light)" opacity=".7" fill="none">
            <circle r="71" stroke-width=".65"/>
            <circle r="84" stroke-dasharray="1 5"/>
            <path d="M-116 0h36M81 0h55M0-91v17"/>
        </g>
        <path d="M-21-60A64 64 0 0 1 56 29L26 49-8 42 14 41 32 29 21 23 48 6 26 0 19-14 46-28 4-36 18-48Z" fill="url(#{id}-grain)" opacity=".25"/>
    </g>
    <g class="clouds" fill="var(--light)" opacity=".55">
        <path d="M9 81 230 78Q254 66 283 71L307 65 376 70 334 73 464 81ZM680 61 732 58 755 52 816 59 942 63ZM579 157 753 153 778 159ZM396 108 448 104 544 109Z"/>
        <path d="M393 118h56m-58-4h18m214 30h86m-63 3h36M286 89h75m424-21h110" stroke="var(--light)" fill="none"/>
    </g>
    <path class="birds" fill="none" stroke="var(--ink-line)" stroke-width="1.6" d="M410 91q6-2 10 3 3-6 10-5m7 8q5 0 7 3 2-4 6-4m-2-19q6-2 10 3 1-6 8-6"/>
    <g data-plate="valley">
        <use href="#{id}-ridge" fill="var(--far)"/>
        <use href="#{id}-ridge" fill="url(#{id}-grain)" opacity=".28"/>
        <path fill="var(--light)" opacity=".52" d="M170 136 242 100 289 137 248 117 257 133 235 114 226 121 224 116ZM335 202 459 155 418 178 436 174 394 193ZM672 196 743 147 776 150 745 151 720 177 726 164ZM862 157 959 76 988 111 959 87 935 116 942 92Z"/>
        <path fill="var(--near)" d="M0 184 164 148 240 175 274 172 368 206 404 202 524 243 572 236 681 191 733 212 820 161 895 185 1060 132V440H0Z"/>
        <path fill="url(#{id}-hatch)" opacity=".4" d="M337 218 404 202 524 243 453 228 459 235 411 218ZM752 207 820 161 895 185 813 175Z"/>
        <path fill="var(--wall)" d="M0 250 199 214 308 229 485 283 598 256 757 221 877 215 1060 148V440H0Z"/>
        <g class="mist" fill="var(--low)" opacity=".5">
            <path d="M102 219Q227 259 324 244L462 259 580 250 492 268 621 276 488 293Z"/>
            <path d="M481 231Q601 236 752 199L652 228 789 221Z"/>
        </g>
        <g data-landmark="bell-tower">
            <path d="M617 240 639 204 698 203 734 231V268H620Z" fill="var(--wall)"/>
            <path d="M611 240 637 201H692L671 239ZM746 233H706L690 204 710 206Z" fill="var(--ink-line)"/>
            <path d="M684 237V142L698 112 712 142V242" fill="var(--wall)" stroke="var(--ink-line)" stroke-width="2"/>
            <path d="M681 153 683 133 687 136 698 66 709 136 713 133 715 154 698 138ZM681 182H716L711 188H685ZM690 176V159Q698 141 706 159V176Z" fill="var(--ink-line)"/>
            <path d="M698 80V54m-6 11h12M684 188V235M637 202l-24 36" stroke="var(--light)" stroke-width="1.7" fill="none"/>
            <circle cx="698" cy="200" r="9" fill="var(--lamp)" stroke="var(--ink-line)" stroke-width="2"/>
            <path d="M698 193v7l5 3" stroke="var(--ink-line)" fill="none" stroke-width="1.6"/>
            <path d="M698 157V173M693 162v10m10-10v10M693 216v7m10-7v7" stroke="var(--lamp)" stroke-width="2"/>
        </g>
        {#each houses as h}
            <use href="#{id}-cottage" transform={'translate('+h[0]+' '+h[1]+') scale('+h[2]+')'}/>
        {/each}
        <path fill="var(--near)" d="M371 326 536 269 597 277 660 262 752 255 890 231 1060 267V440H371Z"/>
        <path fill="var(--low)" opacity=".38" d="M623 271 574 290 679 277 577 307 766 290 414 377 377 325Z"/>
        <g color="var(--pine)">
            {#each trees as tree,i}
                <g transform={'translate('+tree[0]+' '+tree[1]+') scale('+tree[2]+')'}>
                    <use class={{ branch: i%3===0 }} href="#{id}-pine"/>
                </g>
            {/each}
        </g>
        <path fill="var(--pine)" d="M0 291 76 303 181 285 304 297 420 325 531 389 754 278 829 253 947 270 1060 257V440H0Z"/>
        <path fill="var(--ink-line)" d="M0 368 159 333 191 330 235 318 342 303 393 292 417 278 464 283 490 273 510 287 501 302 470 321 450 342 453 368 610 385 749 322 880 309 1060 292V440H0Z"/>
        <path fill="var(--edge)" d="M244 326 342 303 393 292 417 278 464 283 490 273 510 287 482 285 462 292 425 285 433 290 387 303 403 297ZM499 298 469 310 457 335 466 324 438 360 453 325Z"/>
        <path fill="url(#{id}-hatch)" d="M397 310 464 298 448 308 401 318 346 356Z" opacity=".36"/>
        <!-- Tapered shadows sit on the two different slopes of the ledge. -->
        <g data-landmark="wolf" transform="translate(356 188) scale(.87)">
            <path fill="var(--ink-line)" d="M3 129L24 121 46 117 58 111 56 116 33 124ZM73 106L86 104 105 106 122 109 100 111Z"/>
            <path fill="var(--ink-line)" d="M54 69Q63 82 48 96L51 110Q57 110 58 114L45 118 39 94 43 78ZM91 67L84 87 83 101Q89 101 90 106H77L76 89 79 70Z"/>
            <path fill="var(--ink-line)" d="M-14 107Q1 98 11 75Q18 53 40 51L74 48Q93 46 100 27L104 10L113 20L118 11L123 19Q127 16 133 16L146 4Q151 4 150 10L136 29L128 36L126 53L122 50Q122 64 109 75L106 90 107 102Q115 103 116 109L102 108 95 79 90 73Q71 78 47 71Q45 85 27 100L27 116Q35 115 36 122L20 124 18 99 30 77Q14 107-14 107Z"/>
            <path stroke="var(--rim-light)" stroke-opacity=".76" stroke-width="1.3" fill="none"
                d="M-14 107Q1 98 11 75Q18 53 40 51L74 48Q93 46 100 27L104 10L113 20L118 11L123 19Q127 16 133 16L146 4Q151 4 150 10L136 29"/>
            <path fill="var(--edge)" d="M18 66Q28 52 45 53L79 49Q99 44 105 24L100 46L93 55L94 50Q82 58 56 56Q34 54 18 66ZM124 32L112 50L117 48L112 61L122 46Z"/>
            <path fill="var(--rim-light)" d="M123 24L129 21L126 25Z"/>
        </g>
        <g color="var(--ink-line)">
            <use href="#{id}-pine" transform="translate(89 416) scale(3.8)"/>
            <use href="#{id}-pine" transform="translate(955 420) scale(4.3)"/>
            <use href="#{id}-pine" transform="translate(872 411) scale(2.2)"/>
        </g>
    </g>
</svg>

<style>
    .valley {
        position:absolute; inset:0; width:100%; height:100%; pointer-events:none;
        --high:#d2bac0; --low:#fff0d9; --light:#fffbea; --lamp:#655565; --far:#b4a5b0;
        --near:#918897; --wall:#776d7d; --pine:#474052; --ink-line:#282332; --edge:#605368; --rim-light:#ffe6d5;
    }
    .night {
        --high:#111c33; --low:#adb7cd; --light:#f0fcff; --lamp:#ffd2a3; --far:#626986;
        --near:#424960; --wall:#35415d; --pine:#20293e; --ink-line:#0b1221; --edge:#52627c; --rim-light:#cde4ff;
    }
    .stars, .night .birds, .night .sun, .lunar-shadow {opacity:0;}
    .night .stars {opacity:1;}
    .night .lunar-shadow {opacity:.57;}
    @media(prefers-reduced-motion:no-preference) {
        stop {transition:stop-color 1.6s;}
        .valley :is(path,circle,use,g) {transition:fill 1.5s, stroke 1.5s, color 1.5s, opacity 1.25s; animation-play-state:var(--motion-state,running) !important;}
        .orb {translate:0 -16px; transition:translate 1.6s ease-in-out !important;}
        .night .orb {translate:0 0;}
        .clouds {animation:glide 26s ease-in-out infinite alternate;}
        .mist {animation:glide 18s ease-in-out infinite alternate-reverse;}
        .stars {animation:gleam 5.5s ease-in-out infinite alternate;}
        .branch {transform-box:fill-box; transform-origin:50% 100%; animation:wind 8.6s ease-in-out infinite alternate;}
        .birds {animation:soar 26s ease-in-out infinite alternate;}
        [data-landmark=bell-tower] path:last-child {animation:gleam 4s ease-in-out infinite alternate;}
        @keyframes glide {from {translate:-19px 0;} to {translate:24px 0;}}
        @keyframes wind {to {rotate:1.3deg;}}
        @keyframes soar {to {translate:84px -37px;}}
        @keyframes gleam {to {fill-opacity:.46; stroke-opacity:.65;}}
    }
    @media(max-width:700px) { .valley :is(.branch,.clouds,.stars) {animation:none;} }
</style>

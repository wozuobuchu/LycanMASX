<script lang="ts">
    const uid = $props.id();
</script>

<svg viewBox="0 0 466 162" aria-hidden="true">
    <defs>
        <linearGradient id="{uid}-porcelain" x2=".12" y2="1">
            <stop stop-color="#fffcec"/><stop offset=".53" stop-color="#fff"/>
            <stop offset=".82" stop-color="#efffff"/><stop offset="1" stop-color="#a7c6cb"/>
        </linearGradient>
        <!-- Taper the three silhouettes to the same fine edge as the glass. -->
        <g id="{uid}-letters">
            <path d="M12 30Q65 55 50 128Q47 146 29 151Q29 141 7 135L7 133Q33 138 36 131C49 85 33 50 12 32Z"/>
            <path d="M2 77Q35 56 50 17L65 26 58 28Q39 57 3 79ZM1 119Q29 94 38 66L44 80Q30 105 1 121Z"/>
            <path d="M87 10Q118 20 103 37L98 34Q95 21 86 12Z"/>
            <path fill-rule="evenodd" d="M67 33 82 40 123 37 129 30 142 40 136 44 133 88 122 93 122 85 80 88 80 129 108 117 109 119 73 145 71 151 61 137 68 132ZM80 44V62L124 59 125 41ZM80 66V84L122 81 123 63Z"/>
            <path d="M93 86C103 113 126 130 159 135L159 137 144 142 138 150C111 137 97 115 91 86ZM107 111Q127 99 138 85L150 96 144 96Q126 107 107 113Z"/>
            <path d="M219 13 241 20 235 25C231 81 213 128 149 157L148 155C208 113 222 70 219 13Z"/>
            <path d="M232 40C236 92 265 122 304 132L303 134 291 137 283 145C251 125 233 87 230 43Z"/>
            <path d="M310 82C356 63 397 33 412 10L430 23 422 24Q381 64 310 84Z"/>
            <path d="M331 25C370 32 433 52 429 70Q427 78 418 71C399 52 362 36 331 27Z"/>
            <path d="M303 89 425 83 436 70 455 86 320 93 310 96Z"/>
            <path d="M370 65 389 71 384 76 384 135Q384 149 365 153Q364 144 341 138V136L367 138Q372 138 372 131V79Z"/>
            <path d="M346 98 362 108 355 110Q336 132 298 150L297 148Q329 125 346 98ZM400 102C424 107 454 121 452 137Q450 147 440 138C431 125 419 114 399 104Z"/>
        </g>
    </defs>
    <use href="#{uid}-letters" fill="url(#{uid}-porcelain)"/>
    <path fill="#fff" d="M199 14 219 12 221 1 222 12 246 14 223 15 221 25 219 15Z"/>
</svg>

<style>
    svg {width:100%; display:block;}
</style>

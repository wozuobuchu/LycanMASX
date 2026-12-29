<script lang="ts">
    let {id,compact,ready,candidates,seconds,duration,night}: {
        id:string; compact:boolean; ready:boolean[]; candidates:number[]; seconds:number|null; duration:number; night:boolean;
    } = $props();
    const progress=$derived(seconds===null || duration<=0 ? 0 : Math.min(1,seconds/duration));
    // The scene, silvering, clock and seat marks all follow the same cut, starting at the top.
    const outline=$derived(compact
        ? 'M200 14 302 6 383 35 398 112 384 151 398 192 361 283 210 314 41 300 4 261 10 167 3 120 21 36Z'
        : 'M200 35 289 18 381 86 350 144 391 186 318 264 176 302 78 262 94 219 12 180 38 110 113 52Z');
</script>

<svg class="astrolabe" viewBox="0 0 400 320" preserveAspectRatio="none" fill="none" aria-hidden="true">
    <defs>
        <clipPath id="{id}-clip" clipPathUnits="objectBoundingBox">
            <path d={outline} transform="scale(.0025 .003125)"/>
        </clipPath>
        <linearGradient id="{id}-rim" x1=".16" y1=".12" x2=".74" y2=".95">
            <stop stop-color="#fff"/><stop offset=".18" stop-color="#bde4ef"/>
            <stop offset=".42" stop-color="#527c96"/><stop offset=".6" stop-color="#fdf7ff"/>
            <stop offset=".83" stop-color="#719aa7"/><stop offset="1" stop-color="#f8feff"/>
        </linearGradient>
        <linearGradient id="{id}-ice" x2=".35" y2="1">
            <stop stop-color="#faffff"/><stop offset=".46" stop-color="#d9f5f7" stop-opacity=".92"/>
            <stop offset="1" stop-color="#729cb0"/>
        </linearGradient>
        <path id="{id}-star" fill="#fff" d="M-30 5-4-1-3-23 2-3 34-5 4 1 3 26-2 3Z"/>
    </defs>
    {#if !compact}
        <g fill="url(#{id}-rim)">
            <path d="M1 171 6 104 119 24 83 79ZM31 100 56 57 91 54ZM320 31 400 124 355 119Z"/>
            <path d="M65 320 97 248 170 300 118 289ZM223 313 255 275 398 200ZM362 164 398 125 385 185Z"/>
        </g>
        <path fill="#355d79" opacity=".66" d="M25 117 114 32 96 62ZM76 308 113 263 144 286ZM242 307 299 248 330 259Z"/>
    {/if}
    <path d={outline} stroke="url(#{id}-rim)" stroke-width="7" stroke-linejoin="bevel"/>
    {#if compact}
        <path fill="url(#{id}-ice)" d="M0 172 23 230 4 307ZM311 0 386 35 397 104 357 45ZM341 310 400 188 387 264Z"/>
        <use href="#{id}-star" transform="translate(324 16) scale(.64 1.4)"/>
    {:else}
        <path fill="#efffff" opacity=".12" d="M13 179 39 111 114 53 207 34 59 152ZM216 293 362 156 391 186 319 263Z"/>
        <path fill="url(#{id}-ice)" d="M2 232 119 166 77 238 38 267ZM247 23 305 3 346 57 341 102 307 49ZM321 223 387 156 400 197 361 252Z"/>
        <path fill="#ffffff" opacity=".65" d="M2 232 119 166 56 212ZM247 23 305 3 307 49ZM321 223 387 156 364 195Z"/>
        <path stroke="#f6ffff" d="M5 232 119 166 76 239M244 24 305 3 346 57M330 214 387 156M20 154 51 97 114 52 239 27"/>
        <use href="#{id}-star" x="77" y="79"/>
        <use href="#{id}-star" transform="translate(318 264) scale(.74)"/>
        <use href="#{id}-star" transform="translate(61 66) scale(.31)"/>
    {/if}
    <path d={outline} stroke="#24445c" stroke-width="4" opacity=".44"/>
    {#if seconds!==null}
        <path class={['count-arc', { urgent: seconds<=15 }]} d={outline} stroke-width="2.5"
            pathLength="1" stroke-dasharray="1" stroke-dashoffset={1-progress}/>
    {:else}
        {#each ready as lit,i}
            <path class="readiness" d={outline} stroke-width="3.5" opacity={lit ? 1 : .09}
                pathLength={ready.length} stroke-dasharray={'.9 '+(ready.length-.9)} stroke-dashoffset={-i}/>
        {/each}
    {/if}
    {#each candidates as seat}
        <path d={outline} stroke="#ffabc9" stroke-width="9" pathLength={ready.length}
            stroke-dasharray={'.18 '+(ready.length-.18)} stroke-dashoffset={-seat-.36}/>
    {/each}
    <g fill="#fff" transform={compact ? 'translate(200 15) scale(.68 1.2)' : 'translate(200 35)'}>
        {#if night}
            <path d="M2-10A10 10 0 1 0 10 4 9 9 0 0 1 2-10"/>
        {:else}
            <path d="M0-12 3-3 11 0 3 3 0 12-3 3-11 0-3-3Z"/>
        {/if}
    </g>
</svg>

<style>
    .astrolabe {position:absolute;inset:0; width:100%; height:100%; stroke:none; pointer-events:none;}
    .count-arc,.readiness {stroke:var(--phase-color,#ecffff);}
    .urgent {stroke:#ff6588;}
    @media(prefers-reduced-motion:no-preference) {
        .readiness {transition:opacity .45s;}
        .count-arc {transition:stroke-dashoffset .94s linear, stroke .32s;}
        .urgent {animation:warning .75s ease-in-out infinite alternate; animation-play-state:var(--motion-state,running);}
        @keyframes warning {to {opacity:.46;}}
    }
</style>

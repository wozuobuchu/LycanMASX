<script lang="ts">
    let {ready,candidates,seconds,duration,night}: {
        ready:boolean[]; candidates:number[]; seconds:number|null; duration:number; night:boolean;
    } = $props();
    const progress=$derived(seconds===null || duration<=0 ? 0 : Math.min(1,seconds/duration));
</script>

<svg class="astrolabe" viewBox="-180 -180 360 360" fill="none" stroke="currentColor" aria-hidden="true">
    <circle r="132" stroke-width=".7" opacity=".48"/>
    <circle r="146" stroke-width=".8" opacity=".62" pathLength="360" stroke-dasharray="66 24" transform="rotate(12)"/>
    <path stroke-width="1.3" opacity=".67"
        d="M-150-31A153 153 0 0 1-30-150M30-150A153 153 0 0 1 150-31M150 31A153 153 0 0 1 30 150M-30 150A153 153 0 0 1-150 31"/>
    <g stroke-width=".85">
        <path d="M-158 -42 -140 -83 -84 -139 -36 -157M158 -42 140 -83 84 -139 36 -157M-158 42 -140 83 -84 139 -36 157M158 42 140 83 84 139 36 157"/>
        <path d="m-154 0 17-7-6 7 6 7Zm308 0-17-7 6 7-6 7Z" fill="currentColor"/>
        <path d="M-15-159 0-176 15-159 0-142ZM-15 159 0 176 15 159 0 142Z" fill="#101d2d"/>
        {#if night}
            <path d="M2-166a7 7 0 1 0 5 10 7 7 0 0 1-5-10" fill="currentColor"/>
        {:else}
            <circle cy="-159" r="5.5" fill="currentColor"/>
        {/if}
        <path d="m0 150 2 7 6 2-6 2-2 7-2-7-6-2 6-2Z" fill="currentColor"/>
    </g>
    {#each candidates as seat}
        <path d="M-4-145 0-135 4-145Z" fill="#ffc3d3" stroke="#ffedff" stroke-width=".5" transform={'rotate('+(seat*360/ready.length)+')'}/>
    {/each}
    {#if seconds!==null}
        <circle class="count-arc" r="139" stroke-width="3" class:urgent={seconds<=15}
            pathLength="1" stroke-dasharray="1" stroke-dashoffset={1-progress} transform="rotate(-90)"/>
    {:else}
        {#each ready as lit,i}
            <circle class="readiness" r="139" stroke-width="3" opacity={lit ? 1 : .17}
                pathLength={ready.length} stroke-dasharray={'.9 '+(ready.length-.9)}
                transform={'rotate('+(i*360/ready.length-90)+')'}/>
        {/each}
    {/if}
</svg>

<style>
    .astrolabe {position:absolute;inset:0; width:100%; height:100%; color:var(--phase-color,var(--accent)); pointer-events:none;}
    .urgent {stroke:#ff6588;}
    @media(prefers-reduced-motion:no-preference) {
        .readiness {transition:opacity .45s;}
        .count-arc {transition:stroke-dashoffset .94s linear, stroke .32s;}
        .urgent {animation:warning .75s ease-in-out infinite alternate; animation-play-state:var(--motion-state,running);}
        @keyframes warning {to {opacity:.46;}}
    }
</style>

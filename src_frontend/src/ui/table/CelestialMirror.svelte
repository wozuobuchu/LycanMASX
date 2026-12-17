<script lang="ts">
    let {ready,seconds,duration,night}: {
        ready:boolean[]; seconds:number|null; duration:number; night:boolean;
    } = $props();
    const progress=$derived(seconds===null || duration<=0 ? 0 : Math.min(1,seconds/duration));
</script>

<svg class="astrolabe" viewBox="-180 -180 360 360" fill="none" stroke="currentColor" aria-hidden="true">
    <circle r="153" opacity=".37" stroke-width=".7"/>
    <circle r="132" stroke-dasharray="1 6" opacity=".65"/>
    <circle r="146" stroke-width=".7" opacity=".62" stroke-dasharray="67 8 2 8 134 10"/>
    <g class="outer-ring">
        <circle r="161" stroke-width=".8" stroke-dasharray="108 18 42 4 14 67" opacity=".76"/>
        <circle r="165" stroke-width="3" stroke-dasharray=".85 5.91" opacity=".65"/>
        {#each Array(12) as _,i}
            <path transform={'rotate('+30*i+')'} d="M0-159v12m-3-8 3-5 3 5" stroke-width="1.2"/>
        {/each}
    </g>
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
</style>

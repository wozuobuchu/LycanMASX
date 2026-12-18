<script lang="ts">
    let {ready,candidates,seconds,duration,night}: {
        ready:boolean[]; candidates:number[]; seconds:number|null; duration:number; night:boolean;
    } = $props();
    const id = $props.id();
    const progress=$derived(seconds===null || duration<=0 ? 0 : Math.min(1,seconds/duration));
</script>

<svg class="astrolabe" viewBox="-180 -180 360 360" fill="none" stroke="currentColor" aria-hidden="true">
    <defs>
        <linearGradient id="{id}-rim" x1=".12" y1=".1" x2=".93" y2=".79">
            <stop stop-color="#f0f6f8"/><stop offset=".18" stop-color="#a1b7bf" stop-opacity=".28"/>
            <stop offset=".52" stop-color="#eaf6fa" stop-opacity=".08"/>
            <stop offset=".81" stop-color="#b1c3cf" stop-opacity=".62"/><stop offset="1" stop-color="#f9e4ec"/>
        </linearGradient>
    </defs>
    <circle r="136" stroke="url(#{id}-rim)" stroke-width="7"/>
    <circle r="131" stroke-width=".8" opacity=".78"/>
    <g fill="url(#{id}-rim)" stroke="none">
        <path d="M-134-32-123-83-56-141-24-136-72-115-116-75ZM-129-84-134-48-149-19Z"/>
        <path d="M-98-110-70-140-26-148ZM-105 81-37 143-62 144-102 110Z"/>
        <path d="M32 137 110 92 144 15 147 65 114 98ZM63 132 107 119 135 74 103 106Z"/>
        <path d="M125-43 82-107 126-78ZM132-54 140-18 149-36Z"/>
    </g>
    <path stroke="url(#{id}-rim)" stroke-width="1.2" d="M-150 10-123-83-56-141 40-146M-121 91-44 148 67 139 128 92 151 20"/>
    <path stroke="none" fill="#fff" d="M-130-81-125-85-124-102-121-87-91-84-121-82-124-66-126-81ZM98 106 106 104 108 94 110 103 129 106 110 107 108 120 106 108Z"/>
    <g fill="currentColor" stroke="none" transform="translate(0,-153)">
        {#if night}
            <path d="M2-10A10 10 0 1 0 10 4 9 9 0 0 1 2-10"/>
        {:else}
            <circle r="6"/>
        {/if}
    </g>
    {#each candidates as seat}
        <path d="M-4-145 0-135 4-145Z" fill="#ffc3d3" stroke="#ffedff" stroke-width=".5" transform={'rotate('+(seat*360/ready.length)+')'}/>
    {/each}
    {#if seconds!==null}
        <circle class="count-arc" r="140" stroke-width="2" class:urgent={seconds<=15}
            pathLength="1" stroke-dasharray="1" stroke-dashoffset={1-progress} transform="rotate(-90)"/>
    {:else}
        {#each ready as lit,i}
            <circle class="readiness" r="141" stroke-width="3" opacity={lit ? 1 : .09}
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

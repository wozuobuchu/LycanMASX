<script lang="ts">
    import { onMount } from 'svelte';

    let { votes }: { votes: [number, number][] } = $props();
    const uid = $props.id();
    let svg: SVGSVGElement;
    let paths = $state<string[]>([]);

    // The overlay exists only during an announced public ballot. Read the actual grid, including wraps.
    onMount(() => {
        const board = svg.parentElement!;
        const seats = [...board.querySelectorAll<HTMLElement>('.seat-wrap')];
        const wings = [...board.querySelectorAll<HTMLElement>('.wing')];
        function draw() {
            const box = svg.getBoundingClientRect();
            const wide = getComputedStyle(wings[0]).display !== 'contents';
            const gap = getComputedStyle(board);
            const dx = parseFloat(gap.columnGap)/2, dy = parseFloat(gap.rowGap)/2;
            const anchors = seats.map(seat=>{
                const wing = seat.parentElement!, east = wing.classList.contains('east');
                const frame = wing.getBoundingClientRect();
                const cell = seat.getBoundingClientRect();
                const x = cell.left-box.left, y = cell.top-box.top;
                const channel = (east ? frame.left-5 : frame.right+5)-box.left;
                const visible = !wide || (cell.top >= frame.top-1 && cell.top < frame.bottom-12);
                return {x:x+cell.width/2,y,left:x-dx,right:x+cell.width+dx,channel,east,visible};
            });
            paths=votes.flatMap(([from,to])=>{
                const a=anchors[from], b=anchors[to];
                if (!a || !b || !a.visible || !b.visible) return [];
                if (!wide) {
                    const gutter = b.x > a.x || (b.x===a.x && b.y>a.y) ? a.right : a.left;
                    const across = a.y===b.y ? '' : `H${gutter}V${b.y-dy}`;
                    return [`M${a.x-8} ${a.y+5}V${a.y-dy}${across}H${b.x+8}V${b.y+6}`];
                }
                // Enter the side rail through a row gap. Cross the mirror above its outermost tick.
                const edge = a.y+b.y < box.height ? 5 : box.height-5;
                const bridge = a.east===b.east ? '' : `V${edge}H${b.channel}`;
                return [`M${a.x-8} ${a.y+5}V${a.y-4}H${a.channel}${bridge}V${b.y-4}H${b.x+8}V${b.y+6}`];
            });
        }
        const observer=new ResizeObserver(draw);
        observer.observe(board);
        for (const seat of seats) observer.observe(seat);
        for (const wing of wings) wing.addEventListener('scroll',draw,{passive:true});
        draw();
        return ()=>{
            observer.disconnect();
            for (const wing of wings) wing.removeEventListener('scroll',draw);
        };
    });
</script>

<svg class="ballot-links" bind:this={svg} aria-hidden="true">
    <defs>
        <marker id={uid} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M0 0 10 5 0 10 3 5Z" fill="var(--pink)"/>
        </marker>
    </defs>
    {#each paths as d}
        <path class="trace" {d} pathLength="1" fill="none" stroke="var(--pink)" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" marker-end="url(#{uid})"/>
    {/each}
</svg>

<style>
    .ballot-links {position:absolute; inset:0; width:100%; height:100%; pointer-events:none; z-index:1; filter:drop-shadow(0 1px 2px #fff);}
    @media(prefers-reduced-motion:no-preference) {
        .trace {stroke-dasharray:1; animation:draw 1.2s ease-out;}
        @keyframes draw {from {stroke-dashoffset:1;}}
    }
</style>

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
        function draw() {
            const bounds = svg.getBoundingClientRect();
            const style = getComputedStyle(board);
            const dx = parseFloat(style.columnGap) / 2, dy = parseFloat(style.rowGap) / 2;
            const anchors = seats.map(s => {
                const box = s.getBoundingClientRect();
                const left = box.left - bounds.left, top = box.top - bounds.top;
                return {x:left + box.width / 2, y:top, left:left - dx, right:left + box.width + dx};
            });
            paths = votes.flatMap(([from,to]) => {
                const a = anchors[from], b = anchors[to];
                if (!a || !b) return [];
                // Stay in grid gutters so even a vote across several rows clears names and roles.
                const gutter = b.x > a.x || (b.x === a.x && b.y > a.y) ? a.right : a.left;
                const across = a.y === b.y ? '' : `H${gutter}V${b.y-dy}`;
                return [`M${a.x-8} ${a.y+5}V${a.y-dy}${across}H${b.x+8}V${b.y+6}`];
            });
        }
        const observer = new ResizeObserver(draw);
        observer.observe(board);
        for (const seat of seats) observer.observe(seat);
        draw();
        return () => observer.disconnect();
    });
</script>

<svg class="ballot-links" bind:this={svg} aria-hidden="true">
    <defs>
        <marker id={uid} viewBox="0 0 10 10" refX="9" refY="5" markerWidth="5" markerHeight="5" orient="auto">
            <path d="M0 0 10 5 0 10 3 5Z" fill="#ffb1c8"/>
        </marker>
    </defs>
    {#each paths as d}
        <path class="trace" {d} pathLength="1" fill="none" stroke="#ffc8dd" stroke-width="1.6" stroke-linejoin="round" stroke-linecap="round" marker-end="url(#{uid})"/>
    {/each}
</svg>

<style>
    .ballot-links {position:absolute; inset:0; width:100%; height:100%; pointer-events:none; z-index:1; filter:drop-shadow(0 1px 2px #430624);}
    @media(prefers-reduced-motion:no-preference) {
        .trace {stroke-dasharray:1; animation:draw .55s ease-out;}
        @keyframes draw {from {stroke-dashoffset:1;}}
    }
</style>

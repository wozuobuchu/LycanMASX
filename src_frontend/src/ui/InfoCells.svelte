<script lang="ts">
    let { items, label, emphasizeFirst = false }: {
        items: string[]; label: string; emphasizeFirst?: boolean;
    } = $props();
</script>

<ul class="info-cells" class:emphasizeFirst aria-label={label}>
    {#each items as item}<li>{item}</li>{/each}
</ul>

<style>
    .info-cells {
        display: flex; flex-wrap: wrap; width: fit-content; max-width: 100%; gap: 1px;
        padding: 0; margin: 0; overflow: hidden; list-style: none;
        border: 1px solid var(--line); border-radius: var(--control-radius); background: var(--glass);
    }
    li {
        flex: 1 0 auto; max-width: 100%; padding: 4px 9px; text-align: center; overflow-wrap: anywhere;
        font-size: 12px; line-height: 1.5; color: var(--muted); background: #13232c63;
        font-variant-numeric: tabular-nums;
    }
    .emphasizeFirst li:first-child { color: var(--accent); background: var(--item-selected); font-weight: 650; }
</style>

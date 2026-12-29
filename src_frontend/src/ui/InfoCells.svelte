<script lang="ts">
    import Caption from './components/Caption.svelte';
    let { items, samples, label, emphasizeFirst = false }: {
        items: string[]; samples?: (string | string[])[]; label: string; emphasizeFirst?: boolean;
    } = $props();
</script>

<ul class={['info-cells', { emphasizeFirst }]} aria-label={label}>
    {#each items as item,i}
        <li>{#if samples?.[i]}<Caption value={item} sample={samples[i]} wrap={Array.isArray(samples[i])}/>{:else}{item}{/if}</li>
    {/each}
</ul>

<style>
    .info-cells {
        display: flex; flex-wrap: wrap; width: fit-content; max-width: 100%; gap: 0;
        padding: 0; margin: 0; overflow: hidden; list-style: none;
        border-block: 1px solid var(--hairline); border-radius: var(--control-radius); background: var(--glass);
    }
    li {
        flex: 1 0 auto; max-width: 100%; padding: 4px 9px; text-align: center; overflow-wrap: anywhere;
        font-size: 12px; line-height: 1.5; color: var(--ink);
        font-variant-numeric: tabular-nums;
    }
    li + li { border-left: 1px solid var(--hairline); }
    .emphasizeFirst li:first-child { color: var(--accent); background: var(--item-selected); font-weight: 650; }
</style>

<script lang="ts">
    import { glyphHref, type Glyph } from '../data/game-art';
    let { name, size = 18 }: { name: Glyph; size?: number } = $props();
</script>
<svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    <use href={glyphHref(name)} />
</svg>

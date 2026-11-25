<script module lang="ts">
    const portraits = import.meta.glob<string>('../../assets/roles/*.{png,svg,webp}', {
        eager: true, query: '?url&no-inline', import: 'default',
    });
    const previews = import.meta.glob<string>('../../assets/roles/*.{png,webp}', {
        eager: true, query: '?w=160&format=webp&quality=85', import: 'default',
    });
</script>

<script lang="ts">
    import type { RoleId } from '../data/roles';
    import RoleEmblem from './RoleEmblem.svelte';

    let { role, detail = false }: { role: RoleId; detail?: boolean } = $props();
    let file = $derived(['png', 'svg', 'webp'].map(ext => `../../assets/roles/${role}.${ext}`).find(path => portraits[path]));
    let portrait = $derived(file && portraits[file]);
    let preview = $derived(file && (previews[file] ?? portraits[file]));
    let loaded = $state<string>();
    let detailPortrait = $derived(loaded === portrait ? portrait : preview);

    // Keep the preview visible until the full portrait loads, including while offline.
    $effect(() => {
        if (!detail || !portrait || portrait === preview) return;
        const url = portrait;
        const image = new Image();
        image.onload = () => { loaded = url; };
        image.src = url;
        return () => { image.onload = null; };
    });
</script>

<!-- Paint the enlarged transparent portrait with its backing to avoid diagonal seams on reopen. -->
<span class="role-art" aria-hidden="true" style:--detail-portrait={detail && detailPortrait ? `url("${detailPortrait}")` : undefined}>
    {#if preview && !detail}<img src={preview} alt="" decoding="async" width="64" height="96" />{/if}
    {#if detail}
        <span class="seal"><RoleEmblem {role} /></span>
    {/if}
</span>

<style>
    .role-art {
        position: relative;
        display: block;
        width: 100%;
        aspect-ratio: 2 / 3;
        overflow: hidden;
        border-radius: var(--control-radius);
        background-image: var(--detail-portrait, none), url('../../assets/card-background.svg?no-inline');
        background-position: center;
        background-size: contain;
        background-repeat: no-repeat;
    }
    .role-art img, .role-art::after {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
    }
    .role-art img { object-fit: contain; }
    .seal { position: absolute; inset: auto auto 5% 7%; width: 20%; --emblem-width: 100%; }
    .role-art::after {
        content: '';
        background: url('../../assets/card-frame.svg?no-inline') center / 100% 100% no-repeat;
    }
</style>

<script module lang="ts">
    const portraits = import.meta.glob<string>('../../assets/roles/*.{png,svg,webp}', {
        eager: true, query: '?url&no-inline', import: 'default',
    });
    const previews = import.meta.glob<string>('../../assets/roles/*.{png,webp}', {
        eager: true, query: '?w=160&format=webp&quality=85', import: 'default',
    });
</script>

<script lang="ts">
    import type { RoleId } from '../data/catalog';
    import RoleEmblem from './RoleEmblem.svelte';

    let { role, detail = false, emblemFallback = false }: { role: RoleId; detail?: boolean; emblemFallback?: boolean } = $props();
    let portraitRole = $derived(role.replace(/^awakened_/, ''));
    let file = $derived(['png', 'svg', 'webp'].map(ext => `../../assets/roles/${portraitRole}.${ext}`).find(path => portraits[path]));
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
    {:else if !portrait && emblemFallback}
        <span class="fallback"><RoleEmblem {role} /></span>
    {/if}
    {#if portraitRole !== role}
        <svg class="awakening-mark" viewBox="0 0 40 50" aria-hidden="true" focusable="false">
            <path d="M1 0h38v28c0 8-10 14-19 21C11 42 1 36 1 28Z" fill="#342439"/>
            <path d="M4 1h32v26c0 7-8 12-16 18C12 39 4 34 4 27Z" fill="#61466b" stroke="#e7bf79" stroke-width="2"/>
            <path d="M7 2h26v4H7Z" fill="#48324e"/>
            <path d="m20 6 3.8 10.2L32 20l-8.2 3.8L20 34l-3.8-10.2L8 20l8.2-3.8Z" fill="#fff0ca"/>
            <path d="m20 20 3.8 3.8L20 34Zm0 0 3.8-3.8L32 20Z" fill="#daaa68"/>
            <path d="M8 27q12 15 24 0-3 9-12 13-9-4-12-13Z" fill="#f0c981"/>
        </svg>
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
    .fallback { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 44%; --emblem-width: 100%; }
    .awakening-mark { position: absolute; top: 1px; left: 9%; width: clamp(9px, 25%, 46px); height: auto; pointer-events: none; }
    .role-art::after {
        content: '';
        background: url('../../assets/card-frame.svg?no-inline') center / 100% 100% no-repeat;
    }
</style>

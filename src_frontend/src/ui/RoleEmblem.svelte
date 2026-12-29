<script lang="ts">
    import { roleEmblemHref } from '../data/game-art';
    import { roleFaction, type RoleId } from '../data/catalog.ts';
    import { roleTone } from './guide/palette';

    let { role }: { role: RoleId } = $props();
</script>

<svg class="role-emblem" style:color={roleTone[role]} data-faction={roleFaction(role)}
    viewBox="0 0 56 56" aria-hidden="true" focusable="false" fill="none">
    <path d="M28 1 48 9 55 28 48 46 28 55 8 46 1 28 8 9Z" stroke="currentColor" fill="#09131f" stroke-width=".8"/>
    <path d="M28 1 8 46 55 28 8 9 28 55 48 9Z" fill="currentColor" opacity=".18"/>
    <path d="M28 1 54 28 28 55 2 28Z" stroke="currentColor" stroke-width=".55" opacity=".6"/>
    <path d="m28 0 4 6-4 6-4-6Zm0 56-4-6 4-6 4 6Z" fill="currentColor"/>
    <use href={roleEmblemHref(role)} x="8" y="8" width="40" height="40"
        stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" />
</svg>

<style>
    .role-emblem { display:block; flex:none; width:var(--emblem-width,42px); }
</style>

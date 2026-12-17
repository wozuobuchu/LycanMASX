<script lang="ts">
    import { roleEmblemHref } from '../data/game-art';
    import { roles, type RoleId } from '../data/catalog';

    let { role }: { role: RoleId } = $props();
</script>

<svg class="role-emblem" data-faction={roles[role].faction} viewBox="0 0 48 48"
    aria-hidden="true" focusable="false" fill="none">
    <rect class="ground" width="48" height="48" rx="3" />
    <rect x="1.75" y="1.75" width="44.5" height="44.5" rx="1.8" stroke="#dbc39a" stroke-width=".85" />
    <use href={roleEmblemHref(role)} x="2" y="2" width="44" height="44"
        stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" />
</svg>

<style>
    .role-emblem { display: block; flex: none; width: var(--emblem-width, 42px); color: #f6e2bb; }
    .ground { fill: #495c59; }
    [data-faction="狼人"] .ground { fill: #634958; }
    [data-faction="咒狐"] .ground { fill: #655435; }
</style>

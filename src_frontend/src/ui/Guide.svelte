<script lang="ts">
    import { roles, type RoleId } from '../data/roles';
    import { roleAbilities } from '../data/role-abilities';
    import { nativeSkills } from '../data/role-skills';
    import { skills } from '../data/skills';
    import { templates, type TemplateId } from '../data/templates';
    import CatalogList from './CatalogList.svelte';
    import RoleCardArt from './RoleCardArt.svelte';
    import RoleEmblem from './RoleEmblem.svelte';
    import RoomRules from './RoomRules.svelte';
    import type { GuideSection } from './route';

    let { section }: { section: GuideSection } = $props();
    const roleKeys = Object.keys(roles) as RoleId[];
    const templateKeys = Object.keys(templates) as TemplateId[];
</script>

{#if section === 'roles'}
    <CatalogList kind="role" keys={roleKeys} nameOf={key => roles[key].name}>
        {#snippet thumbnail(key: RoleId)}
            <RoleCardArt role={key} />
        {/snippet}
        {#snippet summary(key: RoleId)}
            <small title="初始阵营">{roles[key].faction}阵营</small>
            <p class="ability-preview">{roleAbilities[key]}</p>
        {/snippet}
        {#snippet children(key: RoleId)}
            <div class="detail-intro">
                <RoleCardArt role={key} detail />
                <div>
                    <small title="初始阵营">{roles[key].faction}阵营</small>
                    <p class="ability">{roleAbilities[key]}</p>
                    <h3>原生技能</h3>
                    {#if nativeSkills[key].length}
                        <dl class="skill-list">
                            {#each nativeSkills[key] as id (id)}
                                {@const skill = skills[id]}
                                <div><dt>{skill.name} <small>{skill.trigger}</small></dt><dd>{skill.effect}</dd></div>
                            {/each}
                        </dl>
                    {:else}
                        <p class="subtle">无原生技能</p>
                    {/if}
                </div>
            </div>
        {/snippet}
    </CatalogList>
{:else}
    <CatalogList kind="template" keys={templateKeys} nameOf={key => templates[key].name}>
        {#snippet summary(key: TemplateId)}<small class="player-count">{templates[key].players} 人</small>{/snippet}
        {#snippet children(key: TemplateId)}
            {@const template = templates[key]}
            <RoomRules {template} />
            <h3>配牌</h3>
            <ul class="deck" aria-label={template.name + '配牌'}>
                {#each template.deck as [role, count] (role)}
                    <li data-role={role}><RoleEmblem {role} /><span>{roles[role].name}</span><b>×{count}</b></li>
                {/each}
            </ul>
        {/snippet}
    </CatalogList>
{/if}

<style>
    small { color: var(--muted); font: 500 12px/1.5 system-ui, sans-serif; }
    .ability-preview { margin-top: 5px; color: var(--muted); font-size: 14px; }
    .player-count { white-space: nowrap; font-variant-numeric: tabular-nums; }
    .detail-intro { display: grid; grid-template-columns: 240px minmax(0, 1fr); gap: clamp(20px, 4vw, 36px); align-items: start; }
    .ability { margin-top: 6px; font-size: 17px; }
    h3 { margin: 22px 0 8px; font: 500 21px/1.25 var(--title-font); }
    .skill-list { margin: 0; }
    .skill-list > div { padding: 12px 0; border-top: 1px solid var(--line); }
    .skill-list dt { display: flex; align-items: baseline; flex-wrap: wrap; gap: 10px; font-weight: 600; }
    .deck { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 180px), 1fr)); gap: 0 24px; margin: 0; padding: 0; list-style: none; }
    .deck li { --emblem-width: 36px; display: flex; align-items: center; gap: 10px; padding: 9px 0; border-top: 1px solid var(--line); }
    .deck b { margin-inline-start: auto; color: var(--muted); font-size: 14px; font-weight: 500; font-variant-numeric: tabular-nums; }
    @media (max-width: 580px) {
        .detail-intro { grid-template-columns: minmax(0, 1fr); gap: 16px; }
        .detail-intro > :global(.role-art) { width: min(168px, 100%); justify-self: center; }
    }
</style>

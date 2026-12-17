<script lang="ts">
    import { roles, type RoleId, skills } from '../data/catalog';
    import RoleCardArt from './RoleCardArt.svelte';
    let { role, gallery=false }: { role: RoleId; gallery?:boolean } = $props();
</script>

<div class:detail-intro={!gallery} class:gallery>
    {#if !gallery}<RoleCardArt {role} detail />{/if}
    <div class="role-copy">
        <small title="初始阵营">{roles[role].faction}阵营</small>
        <p class="ability">{roles[role].summary}</p>
        <h3>原生技能</h3>
        {#if roles[role].nativeSkills.length}
            <dl class="skill-list">
                {#each roles[role].nativeSkills as id (id)}
                    {@const skill = skills[id]}
                    <div><dt>{skill.name} <small>{skill.trigger}</small></dt><dd>{skill.effect}</dd></div>
                {/each}
            </dl>
        {:else}
            <p class="subtle">无原生技能</p>
        {/if}
        <h3>参考玩法</h3>
        <p class="reference-play">{roles[role].play}</p>
    </div>
</div>

<style>
    .detail-intro { display: grid; grid-template-columns: minmax(0, 1fr); gap: 16px; align-items: start; }
    .detail-intro > :global(.role-art) { width: min(168px, 100%); justify-self: center; }
    .role-copy { min-width: 0; font-size: 16px; line-height: 1.65; overflow-wrap: anywhere; }
    .role-copy small { color: var(--muted); font: 500 12px/1.5 system-ui, sans-serif; }
    .role-copy p, .skill-list dd { margin: 0; color: var(--ink); }
    .role-copy .ability { margin-top: 4px; }
    .role-copy h3 { margin: 18px 0 6px; font: 600 19px/1.35 var(--title-font); }
    .skill-list { margin: 0; }
    .skill-list > div + div { margin-top: 10px; border-top: 1px solid var(--line); padding-top: 10px; }
    .skill-list dt { display: flex; flex-wrap: wrap; align-items: baseline; gap: 2px 10px; font-weight: 650; }
    .skill-list dd { margin-top: 3px; }
    .role-copy .subtle { color: var(--muted); }
    @media (width > 580px) {
        /* The scrollport height accounts for the header and available viewport space. */
        .detail-intro { grid-template-columns: calc(100cqh * 2 / 3) minmax(0, 1fr); gap: clamp(20px, 4vw, 36px); }
        .detail-intro > :global(.role-art) { position: sticky; top: 0; width: 100%; }
        .role-copy { padding-inline-end: 8px; }
    }
    .gallery .role-copy { padding:0; font-size:clamp(14px,1.18vw,16px); line-height:1.55; color:var(--ink); }
    .gallery .ability { font-size:1.17em; color:#c0dbe2; margin-top:7px; line-height:1.5; }
    .gallery .role-copy h3 { font-size:.82em; color:var(--muted); font-weight:500; letter-spacing:.08em; }
    .gallery .role-copy > small {color:var(--tint); font-size:.85em;}
    .gallery .skill-list dt { color:#e5faff; }
    .gallery .reference-play,.gallery .skill-list dd {color:#c5dce3;}
</style>

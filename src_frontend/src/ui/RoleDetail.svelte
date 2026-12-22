<script lang="ts">
    import { roles, type RoleId, skills } from '../data/catalog';
    let { role }: { role: RoleId } = $props();
</script>

<div class="gallery">
    <div class="role-copy">
        <small title="初始阵营">{roles[role].faction}阵营</small>
        <p class="ability">{roles[role].summary}</p>
        <h3>原生技能</h3>
        {#if roles[role].nativeSkills.length}
            <dl class="skill-list">
                {#each roles[role].nativeSkills as id (id)}
                    {const skill = $derived(skills[id])}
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
    .gallery .role-copy { padding:0; font-size:clamp(14px,1.18vw,16px); line-height:1.55; color:var(--ink); }
    .gallery .ability { font-size:1.17em; color:var(--ink); margin-top:7px; line-height:1.5; }
    .gallery .role-copy h3 { font-size:.82em; color:var(--muted); font-weight:500; letter-spacing:.08em; }
    .gallery .role-copy > small {color:var(--role-ink); font-size:.85em;}
    .gallery .skill-list dt { color:var(--role-ink); }
    .gallery .reference-play,.gallery .skill-list dd {color:var(--muted);}
</style>

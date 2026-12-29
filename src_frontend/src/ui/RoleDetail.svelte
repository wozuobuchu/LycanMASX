<script lang="ts">
    import { t } from '../i18n/ui.ts';
    import { roles, type RoleId, skills } from './catalog.ts';
    let { role, showBrief }: { role: RoleId; showBrief: boolean } = $props();
</script>

<div class="gallery">
    <div class="role-copy">
        <small title={t('initialFaction')}>{t('side',{faction:roles[role].faction})}</small>
        {#if showBrief}<p class="brief">{roles[role].brief}</p>{/if}
        <p class="ability">{roles[role].summary}</p>
        <h3>{t('nativeSkills')}</h3>
        {#if roles[role].nativeSkills.length}
            <dl class="skill-list">
                {#each roles[role].nativeSkills as id (id)}
                    {const skill = $derived(skills[id])}
                    <div>
                        <dt><bdi>{skill.name}</bdi> <small>{skill.trigger}</small></dt>
                        <dd>{skill.effect}</dd>
                    </div>
                {/each}
            </dl>
        {:else}
            <p class="subtle">{t('none')}</p>
        {/if}
        <h3>{t('tips')}</h3>
        <p class="reference-play">{roles[role].play}</p>
    </div>
</div>

<style>
    .role-copy { min-width: 0; font-size: 16px; line-height: 1.65; overflow-wrap: anywhere; }
    .role-copy small { color: var(--muted); font: 500 12px/1.5 system-ui, sans-serif; }
    .role-copy p, .skill-list dd { margin: 0; color: var(--ink); }
    .role-copy .brief { margin-top: 4px; color: var(--muted); }
    .role-copy h3 { margin: 18px 0 6px; font: 600 19px/1.35 var(--title-font); }
    .skill-list { margin: 0; }
    .skill-list > div + div { margin-top: 10px; border-top: 1px solid var(--line); padding-top: 10px; }
    .skill-list dt { display: flex; align-items: baseline; gap: 10px; font-weight: 650; }
    .skill-list dt bdi { flex: 1; }
    .skill-list dd { margin-top: 3px; }
    .role-copy .subtle { color: var(--muted); }
    .gallery .role-copy { padding:0; font-size:clamp(14px,1.18vw,16px); line-height:1.55; color:var(--ink); }
    .gallery .ability { font-size:1.17em; color:var(--ink); margin-top:7px; line-height:1.5; }
    .gallery .role-copy h3 { font-size:.82em; color:var(--muted); font-weight:500; letter-spacing:.08em; }
    .gallery .role-copy > small {color:var(--role-ink); font-size:.85em;}
    .gallery .skill-list dt { color:var(--role-ink); }
    .gallery .reference-play,.gallery .skill-list dd {color:var(--muted);}
</style>

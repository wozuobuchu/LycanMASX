<script lang="ts">
    import { roles, type RoleId } from '../data/roles';
    import { roleAbilities } from '../data/role-abilities';
    import { nativeSkills } from '../data/role-skills';
    import { skills } from '../data/skills';
    import { templates } from '../data/templates';
    import Icon from './Icon.svelte';
    import type { GuideSection } from './route';

    let { section }: { section: GuideSection } = $props();
    const roleKeys = Object.keys(roles) as RoleId[];
    let selectedKey = $state<RoleId>();
    let opener: HTMLButtonElement;
    let closeButton = $state<HTMLButtonElement>();
    let readingArea = $state<HTMLElement>();
    const portraits = import.meta.glob<string>('../../assets/roles/*.webp', {
        eager: true, query: '?url&no-inline', import: 'default',
    });
    function openRole(key: RoleId, button: HTMLButtonElement) {
        opener = button;
        selectedKey = key;
    }
    function returnToCard() {
        selectedKey = undefined;
        opener.focus({ preventScroll: true });
    }
    function cycleFocus(event: KeyboardEvent) {
        if (event.key !== 'Tab') return;
        if (event.shiftKey && document.activeElement === closeButton) {
            event.preventDefault();
            readingArea?.focus({ preventScroll: true });
        } else if (!event.shiftKey && document.activeElement === readingArea) {
            event.preventDefault();
            closeButton?.focus({ preventScroll: true });
        }
    }
</script>

{#snippet artwork(key: RoleId)}
    {@const portrait = portraits['../../assets/roles/' + key + '.webp']}
    <span class="role-art" aria-hidden="true">
        {#if portrait}<img src={portrait} alt="" loading="lazy" width="64" height="96" />{/if}
    </span>
{/snippet}

{#if section === 'roles'}
    <ul class="role-list" aria-label="角色图鉴">
        {#each roleKeys as key (key)}
            {@const role = roles[key]}
            <li class="role-card" data-role={key}>
                {@render artwork(key)}
                <div>
                    <h3><button type="button" class="role-open" aria-haspopup="dialog"
                        onclick={(event) => openRole(key, event.currentTarget)}>{role.name}</button></h3>
                    <small title="初始阵营">{role.faction}阵营</small>
                    <p>{roleAbilities[key]}</p>
                </div>
            </li>
        {/each}
    </ul>
    {#if selectedKey}
        {@const role = roles[selectedKey]}
        <dialog class="role-detail" closedby="any" aria-labelledby="role-title"
            {@attach (node) => node.showModal()} onclose={returnToCard} onkeydown={cycleFocus}>
            <header class="detail-head">
                <h2 id="role-title">{role.name}</h2>
                <button type="button" class="close" aria-label="关闭角色详情" bind:this={closeButton}
                    onclick={(event) => event.currentTarget.closest('dialog')?.close()}><Icon name="close" /></button>
            </header>
            <!-- svelte-ignore a11y_no_noninteractive_tabindex (Keyboard users can focus and scroll the skill descriptions.) -->
            <section class="detail-body" aria-label="角色详情" tabindex="0" bind:this={readingArea}>
                <div class="detail-intro">
                    {@render artwork(selectedKey)}
                    <div><small title="初始阵营">{role.faction}阵营</small><p>{roleAbilities[selectedKey]}</p></div>
                </div>
                <h3>原生技能</h3>
                {#if nativeSkills[selectedKey].length}
                    <dl class="skill-list">
                        {#each nativeSkills[selectedKey] as id (id)}
                            {@const skill = skills[id]}
                            <div><dt>{skill.name} <small>{skill.trigger}</small></dt><dd>{skill.effect}</dd></div>
                        {/each}
                    </dl>
                {:else}
                    <p class="subtle">无原生技能</p>
                {/if}
            </section>
        </dialog>
    {/if}
{:else}
    <div class="template-list">
        {#each Object.entries(templates) as [id, template] (id)}
            <details data-template={id}>
                <summary><span>{template.name}</span><small>{template.players} 人</small></summary>
                <ul aria-label={template.name + '配牌'}>
                    {#each template.deck as [key, count]}
                        <li data-role={key}>{roles[key].name} <span>×{count}</span></li>
                    {/each}
                </ul>
            </details>
        {/each}
    </div>
{/if}

<style>
    .role-list, .template-list ul { list-style: none; margin: 0; padding: 0; }
    .role-card { position: relative; display: grid; grid-template-columns: clamp(48px, 6vw, 64px) 1fr; align-items: start; gap: 14px; padding: 17px 0; }
    .role-card + .role-card, details + details { border-top: 1px solid var(--line); }
    .role-open { border: 0; padding: 0; background: transparent; color: inherit; font: inherit; }
    .role-open::after { content: ''; position: absolute; inset: 0; border-radius: 4px; }
    .role-open:focus-visible { outline: none; }
    .role-open:focus-visible::after { outline: 2px solid var(--gold); outline-offset: -2px; }
    .role-card:hover, .role-card:focus-within { background: var(--panel); }
    .role-card h3 { display: flex; align-items: center; justify-content: space-between; }
    .role-card h3::after { content: ''; width: 6px; height: 6px; margin-inline: 6px; border: solid var(--gold); border-width: 1px 1px 0 0; transform: rotate(45deg); }
    .role-art { display: block; width: 100%; aspect-ratio: 2 / 3; background: url('../../assets/card-back.svg') center / contain no-repeat; }
    .role-art img { display: block; width: 100%; height: 100%; object-fit: cover; border: 1px solid var(--gold); border-radius: 5px; }
    h3 { font: 500 21px/1.25 var(--title-font); margin: 0; }
    small { color: var(--gold); font: 500 12px/1.5 system-ui, sans-serif; }
    .role-card p { font-size: 14px; color: var(--muted); margin-top: 5px; }
    .role-detail {
        width: min(540px, calc(100% - 24px)); max-width: none; max-height: calc(100dvh - 32px);
        margin: auto; padding: 0; overflow: hidden; color: var(--ivory); background: var(--plum);
        border: 1px solid var(--gold); border-radius: 16px; box-shadow: 0 18px 70px #160f1ab3;
    }
    .role-detail[open] { display: flex; flex-direction: column; }
    .role-detail::backdrop { background: rgb(21 14 25 / .76); }
    .detail-head { flex: none; display: flex; align-items: center; justify-content: space-between; padding: 8px 10px 8px 20px; border-bottom: 1px solid var(--line); }
    .detail-head h2 { font-size: clamp(26px, 5vw, 34px); }
    .detail-body { min-height: 0; overflow-y: auto; overscroll-behavior: contain; padding: clamp(16px, 4vw, 26px); }
    .detail-body:focus-visible { outline-offset: -3px; }
    .detail-intro { display: grid; grid-template-columns: clamp(84px, 20vw, 128px) 1fr; gap: clamp(14px, 3vw, 24px); align-items: center; }
    .detail-intro p { margin-top: 6px; }
    .detail-body > h3 { margin: 20px 0 8px; }
    .skill-list { margin: 0; }
    .skill-list > div { padding: 12px 0; border-top: 1px solid var(--line); }
    .skill-list > div:last-child { padding-bottom: 0; }
    .skill-list dt { display: flex; align-items: baseline; flex-wrap: wrap; gap: 10px; font-weight: 600; }
    summary { display: flex; align-items: center; gap: 10px; min-height: 54px; padding: 6px 3px; cursor: pointer; list-style: none; }
    summary::-webkit-details-marker { display: none; }
    summary::before { content: ''; width: 7px; height: 7px; border: solid var(--gold); border-width: 1px 1px 0 0; transform: rotate(45deg); }
    details[open] summary::before { transform: rotate(135deg); }
    summary > span { font: 500 20px/1.35 var(--title-font); }
    summary > small { margin-inline-start: auto; white-space: nowrap; }
    .template-list ul { display: grid; grid-template-columns: repeat(auto-fit, minmax(104px, 1fr)); gap: 4px 18px; padding: 0 3px 16px 20px; }
    .template-list li { display: flex; justify-content: space-between; gap: 4px; color: var(--muted); font-size: 14px; }
    .template-list li span { color: var(--gold); font-variant-numeric: tabular-nums; }
</style>

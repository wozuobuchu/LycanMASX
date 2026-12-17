<script lang="ts">
    import { onMount, onDestroy, tick } from 'svelte';
    import type { Session } from './session.svelte';
    import AiDispatch from './AiDispatch.svelte';
    import ReasoningChoice from './ReasoningChoice.svelte';
    import GameGlyph from './GameGlyph.svelte';
    import { playerAvatarHref } from '../data/game-art';
    import { providers, effortLabel, type ReasoningEffort, type Provider, type ProbeResult } from '../ai/providers';
    import { profiles, saveProfile, deleteProfile, modelConfig, type Profile } from '../ai/profiles';
    import { hosted, temporary, checked, reports } from '../ai/host.svelte';
    import { bytes, localId } from '../protocol/messages';

    let { session }: {session: Session} = $props();
    let saved = $state<Profile[]>([]);
    let items = $derived.by(() => {
        const profilesById = new Map([...saved, ...temporary.values()].map(p => [p.id,p]));
        // Another tab may edit or delete the saved configuration while this tab is hosting it.
        for (const bot of hosted.values()) profilesById.set(bot.profile.id,bot.profile);
        return [...profilesById.values()];
    });
    let selected = $state('');
    let active = $derived(items.find(p => p.id === selected));
    let seat = $derived(hosted.get(selected));
    const tabs = ['房间调度','AI 配置'] as const;
    type Tab = typeof tabs[number];
    let chosenTab = $state<Tab>();
    let tab = $derived(chosenTab ?? (session.bound === null ? 'AI 配置' : '房间调度'));
    let detailOpen = $state(false);
    let effort = $state<ReasoningEffort>(providers.deepseek.defaultEffort);
    let nicknameInput = $state<HTMLInputElement>();
    let detailHeading = $state<HTMLHeadingElement>();
    function switchTab(value: Tab) {
        if (tab === value) return;
        cancelProbe?.();
        edit = null; detailOpen = false;
        apiKey = notice = '';
        chosenTab = value;
    }
    function tabKey(event: KeyboardEvent, index: number) {
        const dest = {ArrowRight:(index+1)%tabs.length, ArrowLeft:(index+tabs.length-1)%tabs.length, Home:0, End:tabs.length-1}[event.key];
        if (dest === undefined || pending) return;
        event.preventDefault();
        switchTab(tabs[dest]);
        document.getElementById('ai-tab-'+dest)?.focus();
    }
    let edit = $state<'new'|'edit'|'copy'|null>(null);
    let nickname = $state(''), provider = $state<Provider>('deepseek'), model = $state(''), apiKey = $state('');
    let originalProvider = $state<Provider>();
    let remember = $state(true), pending = $state(false), notice = $state('');
    let probeWorker: Worker | undefined;
    let cancelProbe: (() => void) | undefined;
    async function load() { saved = await profiles(); if (!items.some(p=>p.id === selected)) selected = items[0]?.id ?? ''; }
    onMount(() => { void load().catch(() => { notice = '无法读取本地配置，仍可使用临时配置'; }); });
    onDestroy(() => { cancelProbe?.(); probeWorker?.terminate(); });
    function choose(id: string) { selected = id; edit = null; apiKey = notice = ''; }
    async function openProfile(id: string) {
        choose(id); detailOpen = true;
        await tick(); detailHeading?.focus();
    }
    async function backToList() {
        edit = null; detailOpen = false; apiKey = '';
        await tick();
        (document.getElementById('profile-'+selected) ?? document.getElementById('add-ai'))?.focus();
    }
    function changeProvider(next: Provider) {
        provider = next; model = providers[next].model; effort = providers[next].defaultEffort;
        apiKey = ''; originalProvider = undefined;
    }
    async function startEdit(mode: 'new'|'edit'|'copy') {
        edit = mode; detailOpen = true; notice = ''; apiKey = '';
        nickname = mode === 'new' ? '' : active?.nickname ?? '';
        provider = mode === 'new' ? 'deepseek' : active?.provider ?? 'deepseek';
        model = mode === 'new' ? providers[provider].model : active?.model ?? '';
        effort = mode === 'new' ? providers[provider].defaultEffort : active!.reasoningEffort;
        originalProvider = mode === 'new' ? undefined : provider;
        remember = mode === 'edit' ? !temporary.has(selected) : true;
        await tick(); nicknameInput?.form?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
    }
    async function perform(task: () => Promise<void>, returnToList = false) {
        if (pending) return;
        const trigger = document.activeElement;
        pending = true; notice = '';
        try { await task(); } catch (error) { notice = error instanceof Error ? error.message : '操作失败'; return; }
        finally {
            pending = false;
            await tick();
            // Disabling a focused button can drop focus, and a new notice shortens the editor.
            if (trigger instanceof HTMLButtonElement && trigger.isConnected && trigger.closest('#ai-content') &&
                (document.activeElement === document.body || document.activeElement === trigger)) {
                trigger.focus();
                trigger.scrollIntoView({block:'nearest'});
            }
        }
        if (returnToList && !detailOpen) await backToList();
    }
    async function save() {
        const current = edit === 'edit' ? active : undefined;
        const bot = current && hosted.get(current.id);
        if (bot && bot.blocked !== 'model') throw new Error('请先退出房间再编辑运行中的席位');
        const key = apiKey.trim() || (originalProvider === provider ? active?.apiKey : '');
        if (!nickname.trim() || bytes(nickname.trim()) > 16 || !model.trim() || !key) throw new Error('请填写 1–16 字节昵称、模型和对应厂商的 Key');
        const profile: Profile = {id:current?.id ?? localId(),nickname:nickname.trim(),model:model.trim(),provider,reasoningEffort:effort,apiKey:key,revision:current?.revision ?? ''};
        let updated: Profile;
        if (remember) { updated = await saveProfile(profile); saved = [...saved.filter(p=>p.id!==profile.id),updated]; }
        else { updated = {...profile,revision:localId()}; temporary.set(profile.id,updated); }
        if (bot && bot.blocked === 'model') bot.profile = updated;
        choose(updated.id); detailOpen = false; notice = remember ? '已保存到本机' : '已添加到本页';
    }
    async function testConnection() {
        if (!active) return;
        const config = modelConfig(active);
        const worker = probeWorker = new Worker(new URL('../ai/probe.worker.ts',import.meta.url),{type:'module'});
        try {
            const result = await new Promise<ProbeResult>((resolve,reject) => {
                cancelProbe = () => reject(new Error('测试已结束'));
                worker.onmessage = ({data}) => resolve(data);
                worker.onerror = () => reject(new Error('验证模块加载失败'));
                worker.postMessage(config);
            });
            notice = result.detail + (result.status ? ' HTTP '+result.status : '');
        } finally { worker.terminate(); cancelProbe = undefined; probeWorker = undefined; }
    }
    async function removeProfile() {
        if (!active || seat || !confirm('删除「'+active.nickname+'」的本地配置？')) return;
        const id = active.id;
        if (!temporary.delete(id)) await deleteProfile(active);
        checked.delete(id); reports.delete(id);
        saved = saved.filter(p => p.id !== id);
        choose(items.find(p => p.id !== id)?.id ?? ''); detailOpen = false;
    }
</script>

<div class="manager">
    <div class="ai-tabs" role="tablist" aria-label="AI 管理分类">
        {#each tabs as item,i}
            <button role="tab" id={'ai-tab-'+i} aria-selected={tab === item} aria-controls="ai-content"
                tabindex={tab === item ? 0 : -1} disabled={pending} onclick={() => switchTab(item)}
                onkeydown={e => tabKey(e,i)}><GameGlyph name={i === 0 ? 'seated' : 'gear'} />{item}</button>
        {/each}
    </div>
    <div role="tabpanel" id="ai-content" aria-labelledby={'ai-tab-'+tabs.indexOf(tab)}>
    {#if tab === '房间调度'}
        <AiDispatch {items} {session}
            repair={id => { switchTab('AI 配置'); choose(id); void startEdit('edit'); }} />
    {:else}
        <div class="library" class:show-detail={detailOpen}>
            <div class="library-list">
                <div class="list-title"><h3>配置名单 <small>{items.length}</small></h3>
                    <button id="add-ai" class="add" disabled={pending} onclick={() => startEdit('new')}><span aria-hidden="true">＋</span>新增 AI</button></div>
                {#if items.length}
                    <ul aria-label="配置名单">
                        {#each items as p (p.id)}
                            <li><button id={'profile-'+p.id} class="profile" aria-label={'查看 '+p.nickname}
                                aria-current={p.id === selected && edit !== 'new' ? 'true' : undefined} disabled={pending}
                                onclick={() => openProfile(p.id)}>
                                <svg class="avatar" viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref(p.id,providers[p.provider].avatar)} /></svg>
                                <span><strong>{p.nickname}</strong><small>{p.model}</small></span>
                            </button></li>
                        {/each}
                    </ul>
                {:else}<p class="empty">还没有 AI 配置。添加后可在房间里安排席位。</p>{/if}
            </div>
            {#if edit || active}
                <section class="profile-detail" aria-label="配置详情">
                    <button class="back" disabled={pending} onclick={() => { notice = ''; void backToList(); }}>‹ 返回名单</button>
                    {#if edit}
                        <form class="editor" onsubmit={e => { e.preventDefault(); void perform(save,true); }}>
                            <h3>{edit === 'new' ? '新增 AI' : edit === 'copy' ? '复制配置' : '编辑配置'}</h3>
                            <label>AI 昵称<input bind:this={nicknameInput} bind:value={nickname} required disabled={pending || (edit==='edit' && !!seat)} /></label>
                            <label>模型厂商<select value={provider} disabled={pending || (edit==='edit' && !!seat)}
                                onchange={e => changeProvider(e.currentTarget.value as Provider)}>
                                {#each Object.entries(providers) as [id,info]}<option value={id}>{info.name}</option>{/each}
                            </select></label>
                            <label>模型名称<input bind:value={model} required disabled={pending} /></label>
                            <ReasoningChoice {provider} bind:value={effort} disabled={pending} />
                            <label>模型 API Key<input type="password" bind:value={apiKey} disabled={pending}
                                placeholder={originalProvider === provider ? '留空沿用当前 Key' : ''} autocomplete="off" /></label>
                            <small>{providers[provider].endpoint}</small>
                            <label>保存位置<select bind:value={remember} disabled={pending || edit === 'edit'}>
                                <option value={true}>本机保存</option><option value={false}>仅当前页面</option>
                            </select></label>
                            <div class="ai-actions"><button class="accent-button" disabled={pending}>保存配置</button>
                                <button type="button" disabled={pending} onclick={() => { notice = ''; void backToList(); }}>取消</button></div>
                        </form>
                    {:else if active}
                        <div class="detail-heading">
                            <svg class="avatar large" viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref(active.id,providers[active.provider].avatar)} /></svg>
                            <div><small>{providers[active.provider].name}</small><h3 tabindex="-1" bind:this={detailHeading}>{active.nickname}</h3></div>
                        </div>
                        <dl><dt>模型</dt><dd>{active.model}</dd><dt>思考强度</dt><dd>{effortLabel(active.reasoningEffort)}</dd>
                            <dt>保存位置</dt><dd>{temporary.has(active.id) ? '仅当前页面' : saved.some(p=>p.id===active?.id && p.revision===active.revision) ? '本机保存' : '本席使用启动时的配置'}</dd>
                            <dt>请求地址</dt><dd>{providers[active.provider].endpoint}</dd></dl>
                        <div class="ai-actions"><button class="accent-button" disabled={pending} onclick={() => perform(testConnection)}>{pending ? '处理中…' : '测试联通'}</button>
                            <button disabled={pending || (!!seat && seat.blocked !== 'model')} onclick={() => startEdit('edit')}>编辑</button>
                            <button disabled={pending} onclick={() => startEdit('copy')}>复制</button>
                            <button class="delete" disabled={pending || !!seat} onclick={() => perform(removeProfile,true)}>删除</button></div>
                    {/if}
                </section>
            {/if}
        </div>
        {#if notice}<p class="notice" role="status">{notice}</p>{/if}
    {/if}
    </div>
</div>

<style>
    .manager { min-height:0; min-width:0; display:flex; flex-direction:column; }
    .ai-tabs { display:flex; gap:12px; border-bottom:1px solid var(--line); flex:none; }
    .ai-tabs button,.back,.add { display:inline-flex; align-items:center; gap:6px; background:none; border:0; color:var(--muted); cursor:pointer; }
    .ai-tabs button { padding:6px clamp(3px,1cqw,10px); min-height:44px; border-bottom:3px solid transparent; }
    .ai-tabs button[aria-selected=true] { border-color:var(--accent); background:linear-gradient(transparent,#81e4f416); color:var(--accent); font-weight:650; }
    [role=tabpanel] { display:flex; flex-direction:column; min-height:0; overflow:auto; overscroll-behavior:contain; }
    /* Keep save errors and probe results in view even when the editor or roster scrolls. */
    .library { display:grid; grid-template-columns:minmax(190px,.85fr) minmax(0,1.2fr); gap:18px; margin:16px 0;
        overflow:auto; overscroll-behavior:contain; scrollbar-width:thin; }
    .library-list,.profile-detail { min-width:0; }
    .list-title,.detail-heading { display:flex; align-items:center; gap:9px; }
    .list-title { justify-content:space-between; }
    h3 { margin:0; font:600 20px var(--title-font); }
    small { font:400 13px/1.45 system-ui; color:var(--muted); overflow-wrap:anywhere; }
    .add { min-height:44px; color:var(--plum); font-weight:650; white-space:nowrap; }
    .empty { color:var(--muted); font-size:14px; line-height:1.6; }
    ul { list-style:none; margin:4px 0 0; padding:0; }
    .profile { display:flex; gap:9px; align-items:center; width:100%; text-align:left; padding:10px 7px; color:var(--ink);
        border:1px solid transparent; border-bottom-color:var(--line); background:none; }
    .profile[aria-current] { border:1px solid var(--accent); background:var(--soft); }
    .profile:hover { background:var(--item-hover); }
    .profile span { display:grid; min-width:0; overflow-wrap:anywhere; }
    .avatar { width:34px; height:34px; flex:none; } .large { width:44px; height:44px; }
    .profile-detail { background:linear-gradient(135deg,#16304388,transparent 70%),var(--paper); border:1px solid var(--line); padding:16px; align-self:start; overflow-wrap:anywhere; }
    dl { display:grid; grid-template-columns:auto minmax(0,1fr); gap:8px 12px; margin:16px 0; font-size:14px; }
    dt { color:var(--muted); } dd { margin:0; }
    .editor { display:grid; gap:12px; } .back { display:none; }
    .delete { color:var(--pink); }
    .notice { flex:none; max-height:30dvh; overflow:auto; overflow-wrap:anywhere; margin-bottom:8px; padding:8px 12px;
        background:var(--soft); border-left:3px solid var(--accent); }
    @container (max-width:520px) {
        .library { display:block; margin:10px 0; } .profile-detail { display:none; }
        .show-detail .library-list { display:none; } .show-detail .profile-detail { display:block; }
        .back { display:flex; min-height:44px; padding:0; margin-bottom:6px; }
        .ai-tabs { gap:12px; } .ai-tabs button { font-size:14px; }
    }
    .profile[aria-current] {box-shadow:inset 3px 0 var(--accent);}
    .add:hover,.back:hover {color:var(--ink);}
    .add:focus-visible {outline-offset:-2px;}
    .list-title small {color:var(--accent);font:600 14px var(--latin);}
    .profile-detail h3 {color:var(--accent);}
    @container(max-width:310px) {
        .ai-tabs {gap:6px;}
        .ai-tabs button {font-size:13px;gap:4px;}
        .profile-detail {padding:10px;}
    }
    @media(forced-colors:active) {
        .ai-tabs button[aria-selected=true], .profile[aria-current] { text-decoration:underline; }
    }
</style>

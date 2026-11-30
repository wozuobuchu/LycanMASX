<script lang="ts">
    import { onMount, onDestroy } from 'svelte';
    import type { Session } from './session.svelte';
    import Probe from './Probe.svelte';
    import AiSeatRow from './AiSeatRow.svelte';
    import { providers, type Provider, type ProbeResult } from '../ai/providers';
    import { profiles, saveProfile, deleteProfile, modelConfig, type Profile } from '../ai/profiles';
    import { hosted, temporary, checked, dispatch, dispatchSeats, isReady, reports } from '../ai/host.svelte';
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
    const tabs = ['房间调度','AI 配置','连接测试'] as const;
    type Tab = typeof tabs[number];
    let chosenTab = $state<Tab>();
    let tab = $derived(chosenTab ?? (session.bound === null ? 'AI 配置' : '房间调度'));
    let selectedItems = $derived(items.filter(p => checked.has(p.id)));
    let canJoin = $derived(session.online && session.bound !== null && selectedItems.some(p => {
        const s = hosted.get(p.id)?.session;
        return !s?.online || s.bound !== session.bound || s.endpoint !== session.endpoint;
    }));
    let canPrepare = $derived(session.online && !!session.pair && !session.pair.room.running && selectedItems.some(p => {
        const s = hosted.get(p.id)?.session;
        return s?.online && s.bound === session.bound && s.endpoint === session.endpoint && s.pair && !isReady(s.pair);
    }));
    function switchTab(value: Tab) {
        if (tab === value) return;
        cancelProbe?.();
        edit = null;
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
    function startEdit(mode: 'new'|'edit'|'copy') {
        edit = mode; notice = ''; apiKey = '';
        nickname = mode === 'new' ? '' : active?.nickname ?? '';
        provider = mode === 'new' ? 'deepseek' : active?.provider ?? 'deepseek';
        model = mode === 'new' ? providers[provider].model : active?.model ?? '';
        originalProvider = mode === 'new' ? undefined : provider;
        remember = mode === 'edit' ? !temporary.has(selected) : true;
    }
    async function perform(task: () => Promise<void>) {
        if (pending) return;
        pending = true; notice = '';
        try { await task(); } catch (error) { notice = error instanceof Error ? error.message : '操作失败'; }
        finally { pending = false; }
    }
    async function save() {
        const current = edit === 'edit' ? active : undefined;
        const bot = current && hosted.get(current.id);
        if (bot && bot.blocked !== 'model') throw new Error('请先退出房间再编辑运行中的席位');
        const key = apiKey.trim() || (originalProvider === provider ? active?.apiKey : '');
        if (!nickname.trim() || bytes(nickname.trim()) > 16 || !model.trim() || !key) throw new Error('请填写 1–16 字节昵称、模型和对应厂商的 Key');
        const profile: Profile = {id:current?.id ?? localId(),nickname:nickname.trim(),model:model.trim(),provider,apiKey:key,revision:current?.revision ?? ''};
        let updated: Profile;
        if (remember) { updated = await saveProfile(profile); saved = [...saved.filter(p=>p.id!==profile.id),updated]; }
        else { updated = {...profile,revision:localId()}; temporary.set(profile.id,updated); }
        if (bot && bot.blocked === 'model') bot.profile = updated;
        choose(updated.id); notice = remember ? '已保存到本机' : '已添加到本页';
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
        choose(items[0]?.id ?? '');
    }
</script>

<div class="manager">
    <div class="ai-tabs" role="tablist" aria-label="AI 管理分类">
        {#each tabs as item,i}
            <button role="tab" id={'ai-tab-'+i} aria-selected={tab === item} aria-controls="ai-content"
                tabindex={tab === item ? 0 : -1} disabled={pending} onclick={() => switchTab(item)}
                onkeydown={e => tabKey(e,i)}>{item}</button>
        {/each}
    </div>
    <div role="tabpanel" id="ai-content" aria-labelledby={'ai-tab-'+tabs.indexOf(tab)}>
    {#if tab === '房间调度'}
        {#if items.length}
            <div class="toolbar">
                <label class="ai-check"><input type="checkbox" checked={selectedItems.length === items.length}
                    indeterminate={selectedItems.length > 0 && selectedItems.length < items.length} disabled={dispatch.running}
                    onchange={e => { for (const p of items) { if (e.currentTarget.checked) checked.add(p.id); else checked.delete(p.id); } }} />全选</label>
                <small>已选 {selectedItems.length} / {items.length}</small>
            </div>
            <div class="ai-actions">
                <button class="accent-button" disabled={!canJoin || dispatch.running}
                    onclick={() => dispatchSeats(session,selectedItems,'join')}>拉入当前房间</button>
                <button class:accent-button={!canJoin} disabled={!canPrepare || dispatch.running}
                    onclick={() => dispatchSeats(session,selectedItems,'prepare')}>入座并准备</button>
            </div>
            {#if session.bound === null}<p class="subtle">进入房间后即可调度 AI。</p>{/if}
            <ul aria-label="AI 名单">{#each items as profile (profile.id)}<AiSeatRow {profile} {session} />{/each}</ul>
        {:else}
            <p class="subtle">还没有 AI 配置。</p>
            <div class="ai-actions"><button onclick={() => { switchTab('AI 配置'); startEdit('new'); }}>新增 AI</button></div>
        {/if}
    {:else}
        {#if tab === 'AI 配置'}
            <div class="ai-actions"><button class="accent-button" disabled={pending} onclick={()=>startEdit('new')}>新增 AI</button></div>
        {/if}
        {#if items.length}
            <label>选择 AI<select value={selected} disabled={pending} onchange={e=>choose(e.currentTarget.value)}>
                {#each items as p (p.id)}<option value={p.id}>{p.nickname} {p.model}</option>{/each}
            </select></label>
        {/if}
        {#if tab === '连接测试'}
            {#if active}
                <small>模型请求发往 {providers[active.provider].endpoint}</small>
                <div class="ai-actions"><button disabled={pending} onclick={() => perform(testConnection)}>测试联通</button></div>
            {/if}
            {#if notice}<p role="status">{notice}</p>{/if}
            <section aria-label="临时验证"><h3>临时直连</h3><Probe /></section>
        {:else}
            {#if edit}
                <form class="editor" onsubmit={e=>{e.preventDefault(); void perform(save);}}>
                    <label>AI 昵称<input bind:value={nickname} required disabled={pending || (edit==='edit' && !!seat)} /></label>
                    <label>模型厂商<select value={provider} disabled={pending || (edit==='edit' && !!seat)} onchange={e=>{ provider=e.currentTarget.value as Provider; model=providers[provider].model; apiKey=''; }}>
                        {#each Object.entries(providers) as [id,info]}<option value={id}>{info.name}</option>{/each}
                    </select></label>
                    <label>模型名称<input bind:value={model} required disabled={pending} /></label>
                    <label>模型 API Key<input type="password" bind:value={apiKey} disabled={pending} placeholder={originalProvider===provider ? '留空沿用当前 Key' : ''} autocomplete="off" /></label>
                    <small>{providers[provider].endpoint}</small>
                    <label class="ai-check"><input type="checkbox" bind:checked={remember} disabled={pending||edit==='edit'} />保存到本机</label>
                    <div class="ai-actions"><button class="accent-button" disabled={pending}>保存配置</button><button type="button" disabled={pending} onclick={()=>choose(selected)}>取消</button></div>
                </form>
            {:else if active}
                <p class="subtle">{providers[active.provider].name} {active.model} {temporary.has(active.id) ? '本页临时' :
                    saved.some(p=>p.id===active?.id && p.revision===active.revision) ? '本机保存' : '本席使用启动时的配置'}</p>
                <small>模型请求发往 {providers[active.provider].endpoint}</small>
                <div class="ai-actions">
                    <button disabled={pending||(!!seat && seat.blocked!=='model')} onclick={()=>startEdit('edit')}>编辑</button>
                    <button disabled={pending} onclick={()=>startEdit('copy')}>复制</button>
                    <button disabled={pending||!!seat} onclick={()=>perform(removeProfile)}>删除</button>
                </div>
            {:else}<p class="subtle">添加模型配置后，可将 AI 拉入当前房间。</p>{/if}
            {#if notice}<p role="status">{notice}</p>{/if}
        {/if}
    {/if}
    </div>
</div>

<style>
    .manager,.manager>[role=tabpanel],.editor { display:grid; min-width:0; gap:12px; }
    .editor { margin:0; }
    h3 { margin:0 0 6px; font:600 18px var(--title-font); }
    ul { margin:0; padding:0; list-style:none; }
    .toolbar { display:flex; align-items:center; justify-content:space-between; gap:8px; }
    small { color:var(--muted); overflow-wrap:anywhere; }
    .ai-tabs { display:grid; grid-template-columns:repeat(3,minmax(0,1fr)); border-bottom:1px solid var(--line); }
    .ai-tabs button { min-width:0; min-height:44px; padding:4px 1px; border:0; border-bottom:3px solid transparent; background:transparent; color:var(--muted); font-size:14px; }
    .ai-tabs button[aria-selected=true] { border-color:var(--accent); color:var(--ink); font-weight:650; }
    .ai-tabs button:hover { background:var(--item-hover); }
</style>

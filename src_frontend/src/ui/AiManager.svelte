<script lang="ts">
    import { getConfirm } from './overlays';
    const confirmAction=getConfirm();
    import Caption from './components/Caption.svelte';
    import LanguagePicker from './LanguagePicker.svelte';
    import { defaultText as base, languageCodes, languageNames, type PlainMessage, type Language } from '../i18n/index.ts';
    import { localized, t, uiLanguage, uiError } from '../i18n/ui.ts';
    import { onMount, onDestroy, tick } from 'svelte';
    import type { GameSession } from '../session/game-session.svelte';
    import AiDispatch from './AiDispatch.svelte';
    import ReasoningChoice from './ReasoningChoice.svelte';
    import GameGlyph from './GameGlyph.svelte';
    import { playerAvatarHref } from '../data/game-art';
    import './ai.css';
    import { effortLabel } from './game-labels';
    import { providers, type ReasoningEffort, type Provider, type ProbeResult } from '../ai/providers';
    import { profiles, saveProfile, deleteProfile, modelConfig, type Profile } from '../ai/profiles';
    import { hosted, temporary, checked, reports } from '../ai/host.svelte';
    import { bytes, localId } from '../protocol/messages';

    let { session }: {session: GameSession} = $props();
    let saved = $state<Profile[]>([]);
    let profilesLoaded = $state(false);
    let items = $derived.by(() => {
        const profilesById = new Map([...saved, ...temporary.values()].map(p => [p.id,p]));
        // Another tab may edit or delete the saved configuration while this tab is hosting it.
        for (const bot of hosted.values()) if (!bot.profile.recoveryOnly) profilesById.set(bot.profile.id,bot.profile);
        return [...profilesById.values()];
    });
    let selected = $state('');
    let active = $derived(items.find(p => p.id === selected));
    let seat = $derived(hosted.get(selected));
    const tabs = ['dispatch','profiles'] as const;
    const tabNames = localized({dispatch:'dispatch', profiles:'profiles'});
    type Tab = typeof tabs[number];
    let chosenTab = $state<Tab>();
    let tab = $derived(chosenTab ?? (session.bound === null ? 'profiles' : 'dispatch'));
    let detailOpen = $state(false);
    let effort = $state<ReasoningEffort>(providers.deepseek.defaultEffort);
    let nicknameInput = $state<HTMLInputElement>();
    let detailHeading = $state<HTMLHeadingElement>();
    function switchTab(value: Tab) {
        if (tab === value) return;
        cancelProbe?.();
        edit = null; editSource = undefined; detailOpen = false;
        apiKey = ''; notice = undefined;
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
    let language = $state<Language>(uiLanguage());
    const locked = $derived(!!seat?.locked);
    const readOnly = $derived(edit === 'edit' && !!seat && !seat.repairable);
    let nickname = $state(''), provider = $state<Provider>('deepseek'), model = $state(''), apiKey = $state('');
    let editSource = $state.raw<Profile>();
    let reuseKey = $state(false);
    let remember = $state(true), pending = $state(false);
    let notice = $state<{detail:string; sample:string; passed?:boolean}>();
    let probeWorker: Worker | undefined;
    let cancelProbe: (() => void) | undefined;
    async function load() { saved = await profiles(); if (!items.some(p=>p.id === selected)) selected = items[0]?.id ?? ''; }
    onMount(() => { void load().catch(() => { notice = {sample:base('localProfilesUnavailableTemporaryProfiles'),get detail(){return t('localProfilesUnavailableTemporaryProfiles');}}; }).finally(()=>profilesLoaded=true); });
    onDestroy(() => { cancelProbe?.(); probeWorker?.terminate(); });
    function choose(id: string) { selected = id; edit = null; editSource = undefined; apiKey = ''; notice = undefined; }
    async function openProfile(id: string) {
        choose(id); detailOpen = true;
        await tick(); detailHeading?.focus();
    }
    async function backToList() {
        edit = null; editSource = undefined; detailOpen = false; apiKey = '';
        await tick();
        (document.getElementById('profile-'+selected) ?? document.getElementById('add-ai'))?.focus();
    }
    function changeProvider(next: Provider) {
        provider = next; model = providers[next].model; effort = providers[next].defaultEffort;
        apiKey = ''; reuseKey = false;
    }
    async function startEdit(mode: 'new'|'edit'|'copy') {
        if (mode === 'edit' && seat && !seat.repairable) return;
        // A hosted seat can leave while the editor is open, revealing a different saved revision.
        const source = mode === 'new' ? undefined : active;
        if (mode !== 'new' && !source) return;
        editSource = source;
        language = source?.language ?? uiLanguage();
        edit = mode; detailOpen = true; notice = undefined; apiKey = '';
        nickname = source?.nickname ?? '';
        provider = source?.provider ?? 'deepseek';
        model = source?.model ?? providers[provider].model;
        effort = source?.reasoningEffort ?? providers[provider].defaultEffort;
        reuseKey = !!source;
        remember = mode === 'edit' ? !temporary.has(selected) : true;
        await tick(); nicknameInput?.form?.querySelector<HTMLInputElement>('input:not(:disabled)')?.focus();
    }
    async function perform(task: () => Promise<void>, returnToList = false) {
        if (pending) return;
        const trigger = document.activeElement;
        pending = true; notice = undefined;
        try { await task(); } catch (error) {
            const key=error instanceof Error && 'messageKey' in error ? error.messageKey as PlainMessage : undefined;
            notice = {
                sample:key ? base(key) : error instanceof Error ? error.message : base('operationFailed'),
                get detail(){return error instanceof Error ? error.message : t('operationFailed');},
            };
            return;
        }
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
        if (edit === 'edit' && (!current || current.id !== editSource?.id || current.revision !== editSource.revision))
            throw uiError('saveFailedOrProfileChanged');
        const bot = current && hosted.get(current.id);
        if (bot && !bot.repairable) throw uiError('leaveTheRoomBeforeEditing');
        const key = apiKey.trim() || (reuseKey && editSource?.provider === provider ? editSource.apiKey : '');
        if (!nickname.trim() || bytes(nickname.trim()) > 16 || !model.trim() || !key) throw uiError('enterA116Byte');
        const profile: Profile = {language,id:current?.id ?? localId(),nickname:nickname.trim(),model:model.trim(),provider,reasoningEffort:effort,apiKey:key,revision:current?.revision ?? ''};
        const room=bot?.session.pair?.room;
        const allowed=()=>!current || (active===current && hosted.get(current.id)===bot &&
            (!bot || (bot.repairable && bot.profile===current && bot.session.pair?.room.game_id===room?.game_id &&
                bot.session.pair?.room.room_id===room?.room_id)));
        const updated=remember ? await saveProfile(profile,allowed) : {...profile,revision:localId()};
        if (!allowed() || (bot && current && !bot.replaceProfile(current,updated))) throw uiError('lockedProfile');
        if (remember) saved = [...saved.filter(p=>p.id!==profile.id),updated];
        else temporary.set(profile.id,updated);
        const stored=remember;
        choose(updated.id); detailOpen = false; notice = {sample:base(stored ? 'savedLocally' : 'addedToTab'),get detail(){return t(stored ? 'savedLocally' : 'addedToTab');}};
    }
    async function testConnection() {
        if (!active) return;
        const config = modelConfig(active);
        const worker = probeWorker = new Worker(new URL('../ai/probe.worker.ts',import.meta.url),{type:'module'});
        try {
            const result = await new Promise<ProbeResult>((resolve,reject) => {
                cancelProbe = () => reject(uiError('testEnded'));
                worker.onmessage = ({data}) => resolve(data);
                worker.onerror = () => reject(uiError('probeFailedToLoad'));
                worker.postMessage(config);
            });
            const suffix=result.status ? ' HTTP '+result.status : '';
            notice = {passed:result.passed,sample:base(result.message)+suffix,get detail(){return t(result.message)+suffix;}};
        } finally { worker.terminate(); cancelProbe = undefined; probeWorker = undefined; }
    }
    async function removeProfile() {
        if (!active || seat) return;
        const target=active;
        if (!await confirmAction(()=>t('deleteLocalProfile',{name:target.nickname})) || active!==target || hosted.has(target.id)) return;
        const id = active.id;
        if (!temporary.delete(id)) await deleteProfile(active,()=>active===target && !hosted.has(id));
        checked.delete(id); reports.delete(id);
        saved = saved.filter(p => p.id !== id);
        choose(items.find(p => p.id !== id)?.id ?? ''); detailOpen = false;
    }
</script>

<div class="manager">
    <div class="ai-tabs framed-tabs" role="tablist" aria-label={t('aiManagementSections')}>
        {#each tabs as item,i}
            <button role="tab" data-tab={item} id={'ai-tab-'+i} aria-selected={tab === item} aria-controls="ai-content"
                tabindex={tab === item ? 0 : -1} disabled={pending} onclick={() => switchTab(item)}
                onkeydown={e => tabKey(e,i)}><GameGlyph name={i === 0 ? 'seated' : 'gear'} />{tabNames[item]}</button>
        {/each}
    </div>
    <div role="tabpanel" id="ai-content" aria-labelledby={'ai-tab-'+tabs.indexOf(tab)}>
    {#if tab === 'dispatch'}
        <AiDispatch {items} {session} {profilesLoaded}
            repair={id => { switchTab('profiles'); choose(id); void startEdit('edit'); }} />
    {:else}
        <div class={['library', { 'show-detail': detailOpen }]}>
            <div class="library-list">
                <div class="list-title"><h3><Caption id="profileList"/> <small>{items.length}</small></h3>
                    <button id="add-ai" class="add" disabled={pending} onclick={() => startEdit('new')}><span aria-hidden="true">＋</span><Caption id="addAI"/></button></div>
                {#if items.length}
                    <ul aria-label={t('profileList')}>
                        {#each items as p (p.id)}
                            <li><button id={'profile-'+p.id} class="profile" aria-label={t('view', {name:p.nickname})}
                                aria-current={p.id === selected && edit !== 'new' ? 'true' : undefined} disabled={pending}
                                onclick={() => openProfile(p.id)}>
                                <svg class="avatar" viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref(p.id,providers[p.provider].avatar)} /></svg>
                                <span><strong>{p.nickname}</strong><small>{p.model}</small></span>
                            </button></li>
                        {/each}
                    </ul>
                {:else}<p class="empty"><Caption id="addAProfileToAssign" wrap/></p>{/if}
            </div>
            {#if edit || active}
                <section class="profile-detail" aria-label={t('profileDetails')}>
                    <button class="back" disabled={pending} onclick={() => { notice = undefined; void backToList(); }}><Caption id="back"/></button>
                    {#if edit}
                        <form class="editor" onsubmit={e => { e.preventDefault(); void perform(save,true); }}>
                            <h3>{edit === 'new' ? t('addAI') : edit === 'copy' ? t('cloneAI') : t('editAI')}</h3>
                            <label>{t('aiName')}<input bind:this={nicknameInput} bind:value={nickname} required disabled={pending || (edit==='edit' && !!seat)} /></label>
                            <label>{t('provider')}<select value={provider} disabled={pending || (edit==='edit' && !!seat)}
                                onchange={e => changeProvider(e.currentTarget.value as Provider)}>
                                {#each Object.entries(providers) as [id,info]}<option value={id}>{info.name}</option>{/each}
                            </select></label>
                            <label>{t('model')}<input bind:value={model} required disabled={pending || readOnly} /></label>
                            <ReasoningChoice {provider} bind:value={effort} disabled={pending || readOnly} />
                            <div class="profile-language">
                                <Caption id="aiLanguage"/>
                                <LanguagePicker profile={readOnly && active ? active.language : language}
                                    disabled={pending || readOnly} locked={readOnly && locked} select={value=>language=value}/>
                            </div>
                            <label>{t('apiKey')}<input type="password" bind:value={apiKey} disabled={pending || readOnly}
                                placeholder={reuseKey ? t('blankKeepsCurrentKey') : ''} autocomplete="off" /></label>
                            <small>{providers[provider].endpoint}</small>
                            <label>{t('storage')}<select bind:value={remember} disabled={pending || edit === 'edit'}>
                                <option value={true}>{t('device')}</option><option value={false}>{t('thisTab')}</option>
                            </select></label>
                            <div class="ai-actions"><button class="accent-button" disabled={pending || readOnly}><Caption id="save"/></button>
                                <button type="button" disabled={pending} onclick={() => { notice = undefined; void backToList(); }}><Caption id="cancel"/></button></div>
                        </form>
                    {:else if active}
                        <div class="detail-heading">
                            <svg class="avatar large" viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref(active.id,providers[active.provider].avatar)} /></svg>
                            <div><small>{providers[active.provider].name}</small><h3 tabindex="-1" bind:this={detailHeading}>{active.nickname}</h3></div>
                        </div>
                        <dl><dt><Caption id="modelLabel"/></dt><dd>{active.model}</dd><dt><Caption id="reasoning"/></dt><dd>{effortLabel(active.reasoningEffort)}</dd>
                            <dt><Caption id="aiLanguage"/></dt>
                            <dd lang="en" translate="no" title={languageNames[active.language]}>{languageCodes[active.language]}</dd>
                            <dt><Caption id="storage"/></dt><dd><Caption id={temporary.has(active.id) ? 'thisTab' : saved.some(p=>p.id===active?.id && p.revision===active.revision) ? 'device' : 'usingOriginalSettings'}/></dd>
                            <dt><Caption id="endpoint"/></dt><dd>{providers[active.provider].endpoint}</dd></dl>
                        <div class="ai-actions"><button class="accent-button" disabled={pending} onclick={() => perform(testConnection)}><Caption id={pending ? 'working':'test'}/></button>
                            <button disabled={pending || (!!seat && !seat.repairable)} title={locked ? t('lockedProfile') : undefined} onclick={() => startEdit('edit')}><Caption id="edit"/></button>
                            <button disabled={pending} onclick={() => startEdit('copy')}><Caption id="copy"/></button>
                            <button class="delete" disabled={pending || !!seat} onclick={() => perform(removeProfile,true)}><Caption id="delete"/></button></div>
                    {/if}
                </section>
            {/if}
        </div>
        {#if notice}<p class="notice" role="status" data-probe-passed={notice.passed}><Caption value={notice.detail} sample={notice.sample} wrap/></p>{/if}
    {/if}
    </div>
</div>

<style>
    .manager { min-height:0; min-width:0; display:flex; flex-direction:column; }
    .ai-tabs { flex:none; padding-bottom:1px; }
    .back,.add { display:inline-flex; align-items:center; gap:6px; background:none; border:0; color:var(--muted); cursor:pointer; }
    .ai-tabs button {flex:1 1 0; max-width:166px; padding:0 4px;}
    [role=tabpanel] { display:flex; flex-direction:column; min-height:0; overflow:auto; overscroll-behavior:contain; }
    /* Keep save errors and probe results in view even when the editor or roster scrolls. */
    .library { display:grid; grid-template-columns:minmax(190px,.85fr) minmax(0,1.2fr); gap:18px; margin:16px 0;
        overflow:auto; overscroll-behavior:contain; scrollbar-width:thin; }
    .detail-heading > div {min-width:0;}
    .detail-heading h3 {overflow:hidden;white-space:nowrap;text-overflow:ellipsis;}
    .library-list,.profile-detail { min-width:0; }
    .list-title,.detail-heading { display:flex; align-items:center; gap:9px; }
    .list-title { justify-content:space-between; }
    .list-title h3 {display:flex; align-items:baseline; gap:5px; min-width:0;}
    .list-title h3 :global(.caption-frame) {width:5.4em;}
    h3 { margin:0; font:600 20px/1.45 var(--title-font); }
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
    .profile-detail { background:var(--glass); border:1px solid var(--line); padding:16px; align-self:start; overflow-wrap:anywhere; }
    dl { display:grid; grid-template-columns:6em minmax(0,1fr); gap:8px; margin:16px 0; font-size:14px; }
    dt { color:var(--muted); }
    dt :global(.caption-frame) {width:100%;} dd { margin:0; }
    .editor { display:grid; margin:0; gap:12px; } .back { display:none; }
    .profile-language {display:grid; gap:5px; font-size:14px; font-weight:600;}
    .delete { color:var(--pink); }
    .notice { flex:none; max-height:30dvh; overflow:auto; overflow-wrap:anywhere; margin-bottom:8px; padding:8px 12px;
        background:var(--soft); border-left:3px solid var(--accent); }
    @container (max-width:520px) {
        .library { display:block; margin:10px 0; } .profile-detail { display:none; }
        .show-detail .library-list { display:none; } .show-detail .profile-detail { display:block; }
        .back { display:flex; min-height:44px; padding:0; margin-bottom:6px; }
        .ai-tabs button { font-size:14px; }
    }
    .profile[aria-current] {box-shadow:inset 3px 0 var(--accent);}
    .add:hover,.back:hover {color:var(--ink);}
    .add:focus-visible {outline-offset:-2px;}
    .list-title small {color:var(--accent);font:600 14px var(--latin);}
    .profile-detail h3 {color:var(--accent);}
    @container(max-width:310px) {
        .ai-tabs button {font-size:13px;gap:4px;}
        .profile-detail {padding:10px;}
    }
    @media(forced-colors:active) {
        .profile[aria-current] { text-decoration:underline; }
    }
</style>

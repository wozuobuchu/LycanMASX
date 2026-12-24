<script lang="ts">
    import { checked, dispatch, hosted, isReady, releaseSeat, reports, roomCommand } from '../ai/host.svelte';
    import type { Profile } from '../ai/profiles';
    import type { GameSession } from '../session/game-session.svelte';
    import { reason } from './session-errors';
    import ActionReceipt from './ActionReceipt.svelte';

    import { providers, effortLabel } from '../ai/providers';
    import { playerAvatarHref } from '../data/game-art';
    import GameGlyph from './GameGlyph.svelte';

    const phases = {
        idle:'待机',joined:'已入房',wrong_room:'恢复到其他房间，等待核对',waiting:'等待新事件',
        loading_notes:'等待读取笔记',queued:'排队',thinking:'思考',syncing:'等待对局记录同步',executing:'执行行动',
    };
    let { profile, session, repair }: {profile: Profile; session: GameSession; repair: (id: string) => void} = $props();
    let bot = $derived(hosted.get(profile.id));
    let s = $derived(bot?.session);
    let pair = $derived(s?.pair);
    let busy = $derived(dispatch.running || bot?.busy || s?.connecting || !s?.online);
    let seats = $derived(pair?.self.actions.find(a => a.action === 'sit')?.seats ?? []);
    let target = $state<number>();
    let leaveScope = $derived(pair?.room.running ? JSON.stringify([s?.endpoint,pair.room.room_id,pair.room.game_id,pair.self.private_stream_id]) : null);
    let confirming = $state<string|null>(null);
    let confirmLeave = $derived(leaveScope !== null && confirming === leaveScope);
    let expanded = $state(false);
    let report = $derived(reports.get(profile.id));

    let roomStatus = $derived.by(() => {
        if (s?.bound == null) {
            if (s?.retryScheduled) return '正在重连';
            if (s?.connecting) return '正在连接';
            if (s && !s.online && !bot?.busy) return '已断线';
            return '未入房';
        }
        const parts = [pair ? pair.self.seat === null ? '观战' : pair.self.seat+' 号席' : '正在同步席位'];
        if (s.bound !== session.bound || s.endpoint !== session.endpoint) parts.unshift('房间 '+s.bound);
        if (pair && pair.self.seat !== null && !pair.room.running) parts.push(isReady(pair) ? '已准备' : '未准备');
        if (!s.online) parts.push(s.connecting ? '正在重连' : '已断线');
        // Results are the original model and tool diagnostics. UI translations belong in this view.
        else if (bot && (bot.blocked || pair?.room.running)) parts.push(bot.activity.phase === 'result' ? bot.activity.detail : phases[bot.activity.phase]);
        return parts.join(' ');
    });

    async function act(action: string, args = {}) {
        const seat = bot;
        if (!seat || !pair || busy) return;
        if (action === 'leave' && leaveScope !== null && !confirmLeave) { confirming = leaveScope; return; }
        reports.delete(profile.id);
        try {
            await seat.manage(async () => {
                if (action === 'leave') {
                    if (!await seat.session.op('leave_room') || seat.session.bound !== null)
                        throw seat.session.issue ?? new Error('离房结果未确认');
                    releaseSeat(profile.id);
                    expanded = false;
                    reports.set(profile.id,'left');
                } else await roomCommand(seat,action,args);
            });
        } catch (error) { reports.set(profile.id,error instanceof Error ? error : new Error('房间操作失败')); }
        confirming = null;
    }
</script>

<li data-hosted={!!bot} data-retrying={s?.retryScheduled} data-phase={bot?.activity.phase} data-blocked={bot?.blocked} class={{ attention: bot?.blocked || report || (s && !s.online && !s.connecting) }}>
    <div class="identity">
        <label class="ai-check">
            <input type="checkbox" aria-label={'选择 '+profile.nickname} checked={checked.has(profile.id)} disabled={dispatch.running}
                onchange={e => e.currentTarget.checked ? checked.add(profile.id) : checked.delete(profile.id)} />
            <svg class="portrait" viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref(profile.id,providers[profile.provider].avatar)} /></svg>
        </label>
        <div class="description">
            <div class="name"><strong>{profile.nickname}</strong>
                <span class={['state', { ready: pair && s?.online && isReady(pair) }]} role="status">
                    <GameGlyph size={14} name={bot?.blocked || report ? 'question' : s && !s.online ? 'offline' : pair && isReady(pair) ? 'ready' : s?.bound != null ? 'seated' : 'empty'} />{roomStatus}
                </span>
            </div>
            <small>{profile.model} <span class="effort">思考 {effortLabel(profile.reasoningEffort)}</span></small>
        </div>
        {#if s?.bound != null}
            <button class="row-toggle" aria-label={'管理 '+profile.nickname} aria-expanded={expanded}
                onclick={() => { expanded = !expanded; confirming = null; }}><GameGlyph name="more"/><span>席位操作</span></button>
        {/if}
    </div>
    {#if report}<p class="result" role="status">{report instanceof Error ? reason(report) : '已退出房间'}</p>{/if}
    {#if bot?.blocked && s?.online && pair && session.online && s.bound === session.bound && s.endpoint === session.endpoint}
        <div class="ai-actions">
            {#if bot.blocked === 'model'}<button disabled={busy} onclick={() => repair(profile.id)}>编辑配置</button>{/if}
            <button disabled={busy} onclick={() => { bot?.retry(session.endpoint,session.bound); reports.delete(profile.id); }}>
            {bot.blocked === 'room' ? '在本房重新启用' : '重试模型连接'}
        </button></div>
    {/if}
    {#if expanded && s?.bound != null}
        <div class="ai-actions details">
            {#if seats.length}
                <label>游玩席位<select value={target != null && seats.includes(target) ? target : seats[0]}
                    onchange={e => target = Number(e.currentTarget.value)}>
                    {#each seats as n}<option value={n}>{n} 号席</option>{/each}
                </select></label>
                <button disabled={busy} onclick={() => act('sit',{seat: target != null && seats.includes(target) ? target : seats[0]})}>移到游玩席</button>
            {/if}
            {#each [['spectate','移到观战席'],['ready','准备参赛'],['unready','取消参赛准备']] as [action,label]}
                {#if pair?.self.actions.some(a => a.action === action)}<button disabled={busy} onclick={() => act(action)}>{label}</button>{/if}
            {/each}
            {#if confirmLeave}<span>局中离房将按离场处理。</span>{/if}
            <button disabled={busy || !pair} onclick={() => act('leave')}>{confirmLeave ? '确认局中离房' : '退出房间'}</button>
            {#if confirmLeave}<button onclick={() => confirming = null}>取消离房</button>{/if}
        </div>
    {/if}
    {#if s?.actionStatus?.state === 'unknown'}<ActionReceipt session={s} />{/if}
    {#if s?.issue && s.issue !== report}<p class="result">{reason(s.issue)}</p>{/if}
</li>

<style>
    li { min-width:0; padding:10px 12px; margin:0 0 6px; border:1px solid var(--line); background:var(--paper); overflow-wrap:anywhere; }
    li:has(input:checked) {background:var(--glass); border-color:var(--control-line); box-shadow:inset 0 1px var(--hairline); }
    .attention { border-color:var(--pink); }
    .identity { display:grid; grid-template-columns:auto minmax(0,1fr) auto; align-items:center; gap:10px; }
    .identity label { cursor:pointer; }
    .portrait { width:38px; height:38px; } .description { min-width:0; }
    .name { display:flex; align-items:center; flex-wrap:wrap; gap:4px 10px; } strong { font-size:16px; }
    small { display:block; margin-top:3px; color:var(--muted); font-size:13px; }
    .effort { white-space:nowrap; }
    .row-toggle { display:inline-flex; gap:5px; align-items:center; justify-content:center; min-height:44px; padding:4px 8px;
        border:1px solid transparent; color:var(--plum); background:none; font-size:13px; }
    .row-toggle:hover,.row-toggle[aria-expanded="true"] { border-color:var(--line); background:var(--soft); }
    .state { display:inline-flex; gap:4px; align-items:center; padding:2px 6px; background:var(--soft);
        color:var(--ink); font-size:12px; }
    .state.ready { color:var(--on-silver); background:var(--silver); }
    .result { margin:6px 0; color:var(--pink); font-size:13px; }
    @container (max-width:380px) {
        li { padding:8px 6px; } .portrait { width:25px; height:25px; }
        .identity { gap:6px; } .identity label { gap:4px; } .row-toggle { min-width:44px; padding:3px; }
        .row-toggle span { display:none; }
    }
    @container (max-width:250px) {
        .identity { position:relative; grid-template-columns:auto minmax(0,1fr); align-items:start; }
        .identity:has(.row-toggle) .name strong { display:flex; align-items:center; min-height:44px; width:100%; padding-right:48px; }
        .row-toggle { position:absolute; top:0; right:0; }
    }
    .details { padding-top:8px; align-items:end; }
    .details span { width:100%; font-size:14px; }
</style>

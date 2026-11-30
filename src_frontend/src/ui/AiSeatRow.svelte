<script lang="ts">
    import { checked, dispatch, hosted, isReady, releaseSeat, reports, roomCommand } from '../ai/host.svelte';
    import type { Profile } from '../ai/profiles';
    import type { Session } from './session.svelte';
    import ActionReceipt from './ActionReceipt.svelte';

    let { profile, session }: {profile: Profile; session: Session} = $props();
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
            if (s?.connecting) return '正在连接';
            if (s && !s.online && !bot?.busy) return '已断线';
            return '未入房';
        }
        const parts = ['房间 '+s.bound, pair ? pair.self.seat === null ? '观战' : pair.self.seat+' 号席' : '正在同步席位'];
        if (pair && pair.self.seat !== null && !pair.room.running) parts.push(isReady(pair) ? '已准备' : '未准备');
        if (!s.online) parts.push(s.connecting ? '正在重连' : '已断线');
        else if (bot && (bot.blocked || pair?.room.running)) parts.push(bot.status);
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
                        throw new Error(seat.session.notice || '离房结果未确认');
                    releaseSeat(profile.id);
                    expanded = false;
                    reports.set(profile.id,'已退出房间');
                } else await roomCommand(seat,action,args);
            });
        } catch (error) { reports.set(profile.id,error instanceof Error ? error.message : '房间操作失败'); }
        confirming = null;
    }
</script>

<li>
    <div class="identity">
        <label class="ai-check">
            <input type="checkbox" aria-label={'选择 '+profile.nickname} checked={checked.has(profile.id)} disabled={dispatch.running}
                onchange={e => e.currentTarget.checked ? checked.add(profile.id) : checked.delete(profile.id)} />
            <span><strong>{profile.nickname}</strong><small>{profile.model}</small></span>
        </label>
        {#if s?.bound != null}
            <button class="row-toggle" aria-label={'管理 '+profile.nickname} aria-expanded={expanded}
                onclick={() => { expanded = !expanded; confirming = null; }}>席位操作</button>
        {/if}
    </div>
    <p class="state" role="status">{roomStatus}</p>
    {#if report}<p class="result" role="status">{report}</p>{/if}
    {#if bot?.blocked && s?.online && pair && session.online && s.bound === session.bound && s.endpoint === session.endpoint}
        <div class="ai-actions"><button disabled={busy} onclick={() => { bot?.retry(session.endpoint,session.bound); reports.delete(profile.id); }}>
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
    {#if s?.notice && s.notice !== report}<p class="result">{s.notice}</p>{/if}
</li>

<style>
    li { min-width:0; padding:10px 0; border-bottom:1px solid var(--line); overflow-wrap:anywhere; }
    .identity { display:flex; align-items:center; justify-content:space-between; gap:8px; }
    .identity label { min-width:0; cursor:pointer; }
    small { display:block; color:var(--muted); font-weight:400; }
    .row-toggle { flex:none; padding:6px 2px; background:transparent; color:var(--accent); border:0; font-size:13px; text-decoration:underline; text-underline-offset:3px; }
    .state,.result { margin:4px 0 0 25px; font-size:13px; }
    .state { color:var(--muted); }
    .details { padding-top:8px; align-items:end; }
    .details span { width:100%; font-size:14px; }
</style>

<script lang="ts">
    import type { GameSession } from '../session/game-session.svelte';
    import type { Profile } from '../ai/profiles';
    import { checked, dispatch, dispatchSeats, hosted, isReady } from '../ai/host.svelte';
    import { isBotId } from '../protocol/messages';
    import AiSeatRow from './AiSeatRow.svelte';
    import GameGlyph from './GameGlyph.svelte';

    let { session, items, repair }: { session: GameSession; items: Profile[]; repair: (id: string) => void } = $props();
    let room = $derived(session.pair?.room);
    let emptySeats = $derived(room ? room.player_count - room.members.filter(member => member.seat !== null).length : null);
    let readyCount = $derived(room?.members.filter(member => member.online && member.ready && member.seat !== null && isBotId(member.user_id)).length ?? 0);
    let selected = $derived(items.filter(profile => checked.has(profile.id)));
    let arrivals = $derived(selected.filter(profile => {
        const bot = hosted.get(profile.id);
        return session.online && session.bound !== null && !bot?.managing &&
            (!bot?.session.online || bot.session.bound === null && bot.session.endpoint === session.endpoint);
    }));
    let entrants = $derived(selected.filter(profile => {
        const bot = hosted.get(profile.id);
        const s = bot?.session;
        return session.online && room && !room.running && !bot?.managing && s?.online && s.endpoint === session.endpoint &&
            s.bound === session.bound && s.pair && !isReady(s.pair);
    }));
    function selectAll(select: boolean) {
        for (const profile of items) {
            if (select) checked.add(profile.id);
            else checked.delete(profile.id);
        }
    }
</script>

<div class="dispatcher">
    {#if room}
        <header class="room-summary" aria-label="调度概况">
            <div class="room-name"><GameGlyph name="deck" size={24} /><h3>房间 {room.room_id}</h3></div>
            <div class="metric"><strong>{emptySeats}</strong><span>空余游玩席</span></div>
            <div class="metric"><strong>{readyCount}</strong><span>已准备 AI</span></div>
        </header>
    {:else if items.length}<p class="empty">进入房间后即可调度 AI。</p>{/if}
    {#if items.length}
        <div class="roster-head"><h3>托管名单 <small>{items.length}</small></h3>
            <label class="ai-check"><input type="checkbox" checked={selected.length === items.length}
                indeterminate={selected.length > 0 && selected.length < items.length} disabled={dispatch.running}
                onchange={e => selectAll(e.currentTarget.checked)} />全选</label>
        </div>
        <ul aria-label="AI 名单">{#each items as profile (profile.id)}<AiSeatRow {profile} {session} {repair} />{/each}</ul>
        <footer>
            <small aria-live="polite">{dispatch.running ? '正在调度' : '已选 '+selected.length+' 名 AI'}</small>
            <div class="ai-actions">
                <button aria-label="拉入当前房间" aria-describedby="arrivals-count"
                    class={{ 'accent-button': arrivals.length > 0 }} disabled={dispatch.running || !arrivals.length}
                    onclick={() => dispatchSeats(session,arrivals,'join')}>拉入当前房间 <b id="arrivals-count">{arrivals.length}</b></button>
                <button aria-label="入座并准备" aria-describedby="entrants-count"
                    class={{ 'accent-button': !arrivals.length }} disabled={dispatch.running || !entrants.length}
                    onclick={() => dispatchSeats(session,entrants,'prepare')}>入座并准备 <b id="entrants-count">{entrants.length}</b></button>
            </div>
        </footer>
    {:else}
        <p class="empty">请先到「AI 配置」添加 AI。</p>
    {/if}
</div>

<style>
    .dispatcher { display:flex; flex-direction:column; min-height:0; gap:0; }
    .room-summary { display:flex; align-items:center; justify-content:space-between; gap:14px; padding:15px 18px; margin:14px 0 5px;
        color:var(--ink); background:var(--veil),var(--glass); border-block:1px solid var(--hairline); clip-path:var(--cut); }
    .room-name { display:flex; align-items:center; gap:10px; margin-right:auto; min-width:0; overflow-wrap:anywhere; }
    h3,p { margin:0; } h3 { font:600 20px var(--title-font); }
    .metric { display:grid; flex:none; padding-left:14px; border-left:1px solid var(--hairline); }
    .metric strong { color:var(--accent);font:650 23px/1.1 var(--latin); } .metric span { font-size:12px; color:var(--muted); }
    .roster-head,footer { display:flex; justify-content:space-between; align-items:center; gap:8px; }
    .roster-head { padding:10px 2px; } .roster-head small { font:500 13px system-ui; color:var(--muted); }
    ul { list-style:none; min-height:0; overflow:auto; overscroll-behavior:contain; padding:0 3px 0 0; margin:0; }
    footer { flex:none; border-top:1px solid var(--line); background:var(--veil); padding:12px 4px; }
    footer b { font:600 12px system-ui; padding:1px 6px; background:var(--item-selected); }
    footer small { color:var(--muted); }
    .empty { padding:16px 4px; }
    @media (max-height:36rem) {
        /* Let the tab panel scroll the whole roster when the summary and footer leave little room. */
        .dispatcher { flex:none; }
        ul { overflow:visible; }
    }
    @container (max-width:450px) {
        .room-summary { display:grid; grid-template-columns:1fr 1fr; gap:8px; padding:10px 12px; }
        .room-name { grid-column:1/-1; } .room-name h3 { font-size:17px; }
        .metric { display:flex; align-items:baseline; gap:6px; padding:0; border:0; }
        footer { display:grid; grid-template-columns:minmax(0,1fr); justify-content:stretch; gap:5px; } footer .ai-actions { display:grid; grid-template-columns:1fr 1fr; }
        footer .ai-actions button { padding:5px 3px; gap:3px; font-size:13px; }
    }
    @container (max-width:250px) {
        footer .ai-actions { grid-template-columns:1fr; gap:4px; }
        footer .ai-actions button { justify-content:space-between; padding-inline:10px; }
    }
</style>

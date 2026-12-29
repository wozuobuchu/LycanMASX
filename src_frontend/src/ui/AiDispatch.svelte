<script lang="ts">
    import Caption from './components/Caption.svelte';
    import { defaultText as base } from '../i18n/index.ts';
    import { t } from '../i18n/ui.ts';
    import type { GameSession } from '../session/game-session.svelte';
    import { recoverableSeats } from '../ai/profile-lock';
    import type { Profile } from '../ai/profiles';
    import { checked, dispatch, dispatchSeats, hosted, isReady } from '../ai/host.svelte';
    import { isBotId } from '../protocol/messages';
    import AiSeatRow from './AiSeatRow.svelte';
    import GameGlyph from './GameGlyph.svelte';

    let { session, items:profiles, profilesLoaded, repair }: { session: GameSession; profilesLoaded:boolean; items: Profile[]; repair: (id: string) => void } = $props();
    const items=$derived.by(()=>{
        const pair=session.pair;
        if (!profilesLoaded || !pair?.room.running) return profiles;
        const seats=new Map(profiles.map(profile=>[profile.id,profile]));
        for (const seat of hosted.values()) {
            if (seat.profile.recoveryOnly && seat.session.bound===pair.room.room_id && seat.session.endpoint===session.endpoint)
                seats.set(seat.profile.id,seat.profile);
        }
        const missing=recoverableSeats(session.endpoint,pair,new Set(seats.keys()));
        return [...seats.values(),...missing];
    });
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
        <header class="room-summary" aria-label={t('dispatchSummary')}>
            <div class="room-name"><GameGlyph name="deck" size={24} /><h3><Caption value={t('room',{room:room.room_id})} sample={base('room',{room:room.room_id})}/></h3></div>
            <div class="metric"><strong>{emptySeats}</strong><span><Caption id="openSeats"/></span></div>
            <div class="metric"><strong>{readyCount}</strong><span><Caption id="aiReady"/></span></div>
        </header>
    {:else if items.length}<p class="empty"><Caption id="enterARoomToAssign"/></p>{/if}
    {#if items.length}
        <div class="roster-head"><h3><Caption id="roster"/><small>{items.length}</small></h3>
            <label class="ai-check"><input type="checkbox" checked={selected.length === items.length}
                indeterminate={selected.length > 0 && selected.length < items.length} disabled={dispatch.running}
                onchange={e => selectAll(e.currentTarget.checked)} /><Caption id="all"/></label>
        </div>
        <ul aria-label={t('aiRoster')}>{#each items as profile (profile.id)}<AiSeatRow {profile} {session} {repair} />{/each}</ul>
        <footer>
            <small aria-live="polite"><Caption value={dispatch.running ? t('assigning') : t('aiSelected',{count:selected.length})} sample={dispatch.running ? base('assigning') : base('aiSelected',{count:selected.length})}/></small>
            <div class="ai-actions">
                <button aria-label={t('inviteToRoom')} aria-describedby="arrivals-count"
                    class={{ 'accent-button': arrivals.length > 0 }} disabled={dispatch.running || !arrivals.length}
                    onclick={() => dispatchSeats(session,arrivals,'join')}><Caption widest id="inviteToRoom"/><b id="arrivals-count">{arrivals.length}</b></button>
                <button aria-label={t('seatReady')} aria-describedby="entrants-count"
                    class={{ 'accent-button': !arrivals.length }} disabled={dispatch.running || !entrants.length}
                    onclick={() => dispatchSeats(session,entrants,'prepare')}><Caption widest id="seatReady"/><b id="entrants-count">{entrants.length}</b></button>
            </div>
        </footer>
    {:else}
        <p class="empty"><Caption id="addAnAIInProfiles"/></p>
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

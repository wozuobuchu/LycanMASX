<script lang="ts">
    import { languages, translator, type Translate } from '../i18n/index.ts';
    import { t, uiError } from '../i18n/ui.ts';
    import { checked, dispatch, hosted, isReady, releaseSeat, reports, roomCommand } from '../ai/host.svelte';
    import type { Profile } from '../ai/profiles';
    import type { GameSession } from '../session/game-session.svelte';
    import { reason } from './session-errors';
    import ActionReceipt from './ActionReceipt.svelte';

    import Caption from './components/Caption.svelte';
    import { effortLabel } from './game-labels';
    import { providers } from '../ai/providers';
    import { playerAvatarHref } from '../data/game-art';
    import GameGlyph from './GameGlyph.svelte';

    const seatActions = [['spectate','spectate'],['ready','readyUp'],['unready','unready']] as const;
    const phases = {
        idle:'idle', joined:'inRoom', wrong_room:'restoredElsewhereChecking', waiting:'waitingForEvents',
        loading_notes:'loadingNotes', queued:'aiQueued', thinking:'thinking', syncing:'waitingForSync', executing:'acting',
    } as const;
    let { profile, session, repair }: {profile: Profile; session: GameSession; repair: (id: string) => void} = $props();
    const effort = (text:Translate) => text('effort',{level:effortLabel(profile.reasoningEffort,text)});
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

    function status(t:Translate) {
        if (s?.bound == null) {
            if (s?.retryScheduled) return t('reconnecting');
            if (s?.connecting) return t('connecting');
            if (s && !s.online && !bot?.busy) return t('disconnected');
            return t('outside');
        }
        const parts = [pair ? pair.self.seat === null ? t('watching') : t('seatLabel', {seat:pair.self.seat}) : t('syncingSeat')];
        if (s.bound !== session.bound || s.endpoint !== session.endpoint) parts.unshift(t('room', {room:s.bound}));
        if (pair && pair.self.seat !== null && !pair.room.running) parts.push(isReady(pair) ? t('playerReady') : t('notReady'));
        if (!s.online) parts.push(s.connecting ? t('reconnecting') : t('disconnected'));
        else if (bot?.delivery === 'backoff') parts.push(t('retryingGameCommand'));
        // Results are the original model and tool diagnostics. UI translations belong in this view.
        else if (bot && (bot.blocked || pair?.room.running)) parts.push(bot.activity.phase === 'result' ? bot.activity.detail : t(phases[bot.activity.phase]));
        return parts.join(' ');
    }
    const statusText = $derived(status(t));

    async function act(action: string, args = {}) {
        const seat = bot;
        if (!seat || !pair || busy) return;
        if (action === 'leave') {
            if (!seat.session.client?.feed?.permitsRoomOperation(pair,'leave_room')) return;
            if (leaveScope !== null && !confirmLeave) { confirming = leaveScope; return; }
        }
        reports.delete(profile.id);
        try {
            await seat.manage(async () => {
                if (action === 'leave') {
                    if (!await seat.session.op('leave_room') || seat.session.bound !== null)
                        throw seat.session.issue ?? uiError('exitUnconfirmed');
                    releaseSeat(profile.id);
                    expanded = false;
                    reports.set(profile.id,'left');
                } else await roomCommand(seat,action,args);
            });
        } catch (error) { reports.set(profile.id,error instanceof Error ? error : uiError('roomOperationFailed')); }
        confirming = null;
    }
</script>

<li data-hosted={!!bot} data-delivery={bot?.delivery} data-retrying={s?.retryScheduled} data-phase={bot?.activity.phase} data-blocked={bot?.blocked} class={{ attention: bot?.blocked || report || (s && !s.online && !s.connecting) }}>
    <div class="identity">
        <label class="ai-check">
            <input type="checkbox" aria-label={t('select', {name:profile.nickname})} checked={checked.has(profile.id)} disabled={dispatch.running}
                onchange={e => e.currentTarget.checked ? checked.add(profile.id) : checked.delete(profile.id)} />
            <svg class="portrait" viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref(profile.id,providers[profile.provider].avatar)} /></svg>
        </label>
        <div class="description">
            <div class="name"><strong>{profile.nickname}</strong>
                <span class={['state', { ready: pair && s?.online && isReady(pair) }]} role="status">
                    <GameGlyph size={14} name={bot?.blocked || report ? 'question' : s && !s.online ? 'offline' : pair && isReady(pair) ? 'ready' : s?.bound != null ? 'seated' : 'empty'} />
                    <span class="state-text" title={statusText}>
                        {#each languages as language}
                            <span aria-hidden="true" lang={language} data-sample={status(translator(language))}></span>
                        {/each}
                        <bdi>{statusText}</bdi>
                    </span>
                </span>
            </div>
            <small>{#if profile.recoveryOnly}{t('missingProfile')}{:else}{profile.model} <span class="effort"><Caption value={effort(t)} sample={languages.map(lang=>effort(translator(lang)))}/></span>{/if}</small>
        </div>
        {#if s?.bound != null}
            <button class="row-toggle" aria-label={t('manage', {name:profile.nickname})} aria-expanded={expanded}
                onclick={() => { expanded = !expanded; confirming = null; }}><GameGlyph name="more"/><span><Caption id="seatTools"/></span></button>
        {/if}
    </div>
    {#if report}<p class="result" role="status">{report instanceof Error ? reason(report) : t('leftRoom')}</p>{/if}
    {#if bot?.blocked && s?.online && pair && session.online && s.bound === session.bound && s.endpoint === session.endpoint}
        <div class="ai-actions">
            {#if bot.blocked === 'model'}<button disabled={busy || !bot.repairable} title={bot.locked ? t('lockedProfile') : undefined} onclick={() => repair(profile.id)}><Caption id="editAI"/></button>{/if}
            <button disabled={busy} onclick={() => { bot?.retry(session.endpoint,session.bound); reports.delete(profile.id); }}>
            <Caption id={bot.blocked === 'room' ? 'enableHere':'retryModel'}/>
        </button></div>
    {/if}
    {#if expanded && s?.bound != null}
        <div class="ai-actions details">
            {#if seats.length}
                <label><Caption id="playerSeat"/><select value={target != null && seats.includes(target) ? target : seats[0]}
                    onchange={e => target = Number(e.currentTarget.value)}>
                    {#each seats as n}<option value={n}>{t('seatLabel', {seat:n})}</option>{/each}
                </select></label>
                <button disabled={busy} onclick={() => act('sit',{seat: target != null && seats.includes(target) ? target : seats[0]})}><Caption id="takeSeat"/></button>
            {/if}
            {#each seatActions as [action,label]}
                {#if pair?.self.actions.some(a => a.action === action)}<button disabled={busy} onclick={() => act(action)}><Caption id={label}/></button>{/if}
            {/each}
            {#if confirmLeave}<span><Caption id="leavingCountsAsQuittingThis"/></span>{/if}
            <button disabled={busy || !pair} onclick={() => act('leave')}><Caption id={confirmLeave ? 'confirmExit':'leave'}/></button>
            {#if confirmLeave}<button onclick={() => confirming = null}><Caption id="stay"/></button>{/if}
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
    .state :global(svg) { flex:none; }
    /* Size one cell for all translations, including wrapped lines on narrow displays. */
    .state-text { display:grid; min-width:0; align-items:center; }
    .state-text > * { grid-area:1/1; }
    .state-text > span::before { content:attr(data-sample); visibility:hidden; }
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

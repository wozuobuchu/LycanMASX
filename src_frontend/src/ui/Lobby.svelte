<script lang="ts">
    import { getConfirm } from './overlays';
    const confirmAction=getConfirm();
    import { defaultText as base } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { templates, type TemplateId } from '../data/catalog.ts';
    import { localized, t } from '../i18n/ui.ts';
    import { onMount } from 'svelte';
    import SectionTitle from './components/SectionTitle.svelte';
    import ShardParticles from './effects/ShardParticles.svelte';
    import { presetName } from './game-labels';
    import type { HumanSession } from './session.svelte';
    import { isAdminId } from '../protocol/messages';
    import InfoCells from './InfoCells.svelte';
    let {session}: {session:HumanSession} = $props();
    const labels: Record<string,string> = localized({seatable:'join', spectate_only:'watch', full:'full'});
    const statusLabels = localized({idle:'open', playing:'live', unavailable:'nA'});
    let filter = $state('all');
    let rooms = $derived(session.game.rooms.filter(room=>filter === 'all' || filter === room.state));
    onMount(() => {
        void session.game.directory();
        const timer = setInterval(() => { if (document.visibilityState === 'visible') void session.game.directory(); }, 1500);
        return () => clearInterval(timer);
    });
</script>
<div class="live-lobby">
    <header class="page-heading lobby-heading">
        <SectionTitle sample={base('lobby')} title={t('lobby')} level="h1" english="LOBBY"/>
        {#if session.game.client?.credentials}
            <div class="player-identity" role="group" aria-label={t('player')}>
                <div><strong>{session.game.displayName}</strong><small data-user-id={session.game.client.credentials.user_id}>UID {session.game.client.credentials.user_id}</small></div>
                <button class="identity-logout" aria-busy={!!session.game.sending.logout} disabled={!!session.game.sending.logout}
                    onclick={async () => {
                        const client=session.game.client;
                        if (await confirmAction(()=>t('thisTemporaryIdentityWillExpire')) && session.game.client===client && session.game.bound===null) void session.game.op('logout');
                    }}><Caption id="signOut"/></button>
            </div>
        {/if}
        <InfoCells label={t('currentServer')} samples={[base('server')]} items={[t('server'), session.game.endpoint]} />
    </header>
    {#if session.closedGame}<details class="game-box"><summary>{t('gameEndedWhenRoomClosed', {room:session.closedGame.room})}</summary>
        <InfoCells label={t('finalInfo')} samples={[base('game',{id:session.closedGame.game}),base('participants')]} items={[t('game', {id:session.closedGame.game}), t('participants')]} />
        <ol aria-label={t('participants')}>{#each session.closedGame.players as p}<li>{t('participant', {seat:p.seat, name:p.display_name})}</li>{/each}</ol>
    </details>{/if}
    <section class="room-card">
        {#await import('./scenes/ArchiveScene.svelte') then scene}
            <scene.default view="lobby"/>
        {:catch}
            <!-- The room directory stays usable if the optional illustration cannot be loaded. -->
        {/await}
        <ShardParticles/>
        <svg viewBox="0 0 1100 300" preserveAspectRatio="none" aria-hidden="true">
            <path fill="#b6f8ff18" d="M577 0 185 300H42L306 126ZM801 300 932 0h168v130L949 300Z"/>
            <path stroke="#cdf6ff77" stroke-width="1.5" fill="none" d="M0 84 185 300 577 0M0 286l246-113L111 300m960 0 29-114L824 255 934 0M1100 60 949 300"/>
        </svg>
        <div class="room-copy"><small aria-hidden="true">LYCANMASX  /  01</small><h2><Caption id="create"/></h2><p><Caption id="invitePlayersOnThisServer" wrap/></p>
            <button class="primary cut" aria-busy={!!session.game.sending.create_room} disabled={session.game.lobbyAction !== null} onclick={() => session.game.op('create_room')}><Caption id="create"/></button></div>
    </section>
    <section class="game-box directory"><div class="game-bar"><h2><Caption id="rooms"/></h2>
        <select aria-label={t('filterRooms')} bind:value={filter}>
            <option value="all">{t('allRooms')}</option>
            {#each Object.entries(labels) as [key,label]}<option value={key}>{label}</option>{/each}
        </select><button aria-busy={!!session.game.sending.directory} onclick={() => session.game.directory(true)}><Caption widest id="refreshRooms"/></button></div>
        {#each rooms as room (room.id)}
            {const status = $derived(room.state === 'full' ? 'unavailable' : room.running ? 'playing' : 'idle')}
            <div class="room-line" data-room-id={room.id}><div class="room-summary">
                <div class="room-title"><strong><Caption value={presetName(room.preset)} sample={room.preset ? templates[room.preset as TemplateId]?.name ?? base('custom') : base('custom')}/></strong>
                    <span class="room-status" data-status={status}>
                        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                            {#if status === 'idle'}<circle cx="6" cy="6" r="3.3" fill="none" stroke="currentColor" stroke-width="1.8" />
                            {:else if status === 'playing'}<path d="M3 1.5 10 6l-7 4.5Z" fill="currentColor" />
                            {:else}<path d="M2 6h8" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />{/if}
                        </svg>
                        <Caption value={statusLabels[status]} sample={base(status==='playing' ? 'live' : status==='idle' ? 'open' : 'nA')}/>
                    </span>
                </div>
                <InfoCells label={t('roomInfo')} emphasizeFirst
                    samples={[base(room.state==='full' ? 'full' : room.state==='seatable' ? 'join' : 'watch'),base('room',{room:room.id}),base('seats',{seated:room.seats,total:room.players}),
                        base('fans',{count:room.watchers}),base('total',{count:room.count,capacity:session.game.capacity})]} items={[labels[room.state], t('room', {room:room.id}),
                    t('seats', {seated:room.seats, total:room.players}), t('fans', {count:room.watchers}), t('total', {count:room.count, capacity:session.game.capacity})]} /></div>
                <div class="game-row">
                    <button class="cut" disabled={room.state === 'full' || session.game.lobbyAction !== null} aria-busy={session.game.lobbyAction === 'join/'+room.id && !!session.game.sending.join}
                        onclick={() => session.game.join(room.id)}><Caption id="joinRoom"/></button>
                    {#if isAdminId(session.game.client?.credentials?.user_id)}
                        <button disabled={session.game.lobbyAction !== null} aria-busy={!!session.game.sending['close/'+room.id]}
                            onclick={() => session.game.closeFromLobby(room.id)}><Caption id="close"/></button>
                    {/if}
                </div></div>
        {:else}<p>{session.game.rooms.length ? t('noMatchingRooms') : t('noRoomsYetCreateOne')}</p>{/each}
    </section>
    {#if session.game.client?.credentials}<details class="game-box"><summary>{t('viewServerCredentials')}</summary>
        <p>{t('userID')}<code>{session.game.client.credentials.user_id}</code></p>
        <label>{t('serverToken')}<input readonly value={session.game.client.credentials.token} aria-label={t('serverToken')} /></label>
    </details>{/if}
</div>

<style>
    .game-bar + .room-line { margin-block-start: 14px; }
    .room-title { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
    .room-status { display: inline-flex; align-items: center; gap: 3px; color: var(--muted); font-size: 12px; white-space: nowrap; }
    .room-status[data-status="idle"] { color: #094638; }
    .room-status[data-status="playing"] { color: #632d22; }
    .lobby-heading {display:flex; flex-wrap:wrap; align-items:center; gap:16px 34px; margin-bottom:20px;}
    .player-identity {margin-inline-start:auto;}
    .player-identity strong {font-size:18px;}
    .room-card {position:relative; isolation:isolate; min-height:clamp(198px,30dvh,360px); padding:clamp(18px,3vw,42px);
        background:var(--panel);
        border:1px solid var(--hairline); clip-path:polygon(0 0,100% 0,100% calc(100% - 28px),calc(100% - 28px) 100%,0 100%);
    }
    .room-card::before {content:''; position:absolute; inset:0; z-index:-1; background:var(--illustration-glass);}
    .room-card > svg {position:absolute; z-index:-1; width:100%; height:100%; pointer-events:none;}
    .room-copy {position:relative; display:grid; gap:10px; padding:0;}
    .room-copy h2 {font-weight:700; font-size:clamp(26px,3vw,40px);}
    .room-copy h2 :global(.caption-frame > bdi) {inset-block:-3px;align-content:center;}
    .room-copy p {margin:0; color:var(--ink); font-size:14px;}
    .room-copy small {font:600 11px var(--latin); letter-spacing:.3em; color:var(--accent);}
    .room-copy button {margin-top:10px; min-width:min(185px,100%); letter-spacing:.15em;}
    .directory {background:var(--glass); border-top:1px solid var(--control-line);}
    .game-bar h2 {font-size:22px; background:var(--veil); border-left:6px double var(--accent); padding-inline:12px 36px; font-weight:700;}
    .game-bar select {width:7em; font-size:14px;}
    .room-line button,.game-bar button {min-height:44px;}
    .room-line button {min-width:100px;}
    .room-line:last-child {padding-bottom:0;}
    .room-title strong {font-size:17px;}
    .room-status {font-size:13px; font-weight:600;}
    @media(max-width:780px) {
        .lobby-heading {display:grid;gap:10px;}
        .player-identity {margin:0;}
        .room-copy {background:var(--glass); padding:12px; margin:-10px;}
        .room-copy p {font-size:13px;}
        .game-bar {gap:6px;}
        .game-bar h2 {width:100%;margin-bottom:6px;}
        .game-bar select {flex:1;}
        .room-line .game-row {width:100%;}
        .room-line button {flex:1;}
    }
</style>

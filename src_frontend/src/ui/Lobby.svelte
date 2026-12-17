<script lang="ts">
    import { onMount } from 'svelte';
    import SectionTitle from './components/SectionTitle.svelte';
    import ShardParticles from './effects/ShardParticles.svelte';
    import { presetName } from './game-labels';
    import type { Session } from './session.svelte';
    import { isAdminId } from '../protocol/messages';
    import InfoCells from './InfoCells.svelte';
    let {session}: {session:Session} = $props();
    const labels: Record<string,string> = {seatable:'可入座', spectate_only:'仅观战', full:'已满'};
    const statusLabels = {idle:'空闲', playing:'游戏中', unavailable:'不可用'};
    let filter = $state('all');
    let rooms = $derived(session.rooms.filter(room=>filter === 'all' || filter === room.state));
    onMount(() => {
        void session.directory();
        const timer = setInterval(() => { if (document.visibilityState === 'visible') void session.directory(); }, 1500);
        return () => clearInterval(timer);
    });
</script>
<div class="live-lobby">
    <div class="atmosphere" aria-hidden="true"></div>
    <header class="page-heading lobby-heading">
        <SectionTitle title="游戏大厅" level="h1" english="LOBBY"/>
        {#if session.client?.credentials}
            <div class="player-identity" role="group" aria-label="当前玩家">
                <div><strong>{session.displayName}</strong><small>UID {session.client.credentials.user_id}</small></div>
                <button class="identity-logout" aria-busy={!!session.sending.logout} disabled={!!session.sending.logout}
                    onclick={() => {if (confirm('注销后此临时身份将失效，确认注销？')) void session.op('logout');}}>注销身份</button>
            </div>
        {/if}
        <InfoCells label="当前服务器" items={['服务器', session.endpoint]} />
    </header>
    {#if session.closedGame}<details class="game-box"><summary>房间 {session.closedGame.room} 的对局已因关房结束</summary>
        <InfoCells label="终局信息" items={['局号 ' + session.closedGame.game, '参赛名单']} />
        <ol aria-label="参赛名单">{#each session.closedGame.players as p}<li>{p.seat} 号　{p.display_name}</li>{/each}</ol>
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
        <div class="room-copy"><small aria-hidden="true">LYCANMASX  /  01</small><h2>创建房间</h2><p>邀请同服玩家入座，选择板型与房规。</p>
            <button class="primary cut" aria-busy={!!session.sending.create_room} disabled={session.lobbyAction !== null} onclick={() => session.op('create_room')}>创建房间</button></div>
    </section>
    <section class="game-box directory"><div class="game-bar"><h2>房间目录</h2>
        <select aria-label="筛选房间" bind:value={filter}>
            <option value="all">全部房间</option>
            {#each Object.entries(labels) as [key,label]}<option value={key}>{label}</option>{/each}
        </select><button aria-busy={!!session.sending.directory} onclick={() => session.directory(true)}>刷新房间</button></div>
        {#each rooms as room (room.id)}
            {@const status = room.state === 'full' ? 'unavailable' : room.running ? 'playing' : 'idle'}
            <div class="room-line" data-room-id={room.id}><div class="room-summary">
                <div class="room-title"><strong>{presetName(room.preset)}</strong>
                    <span class="room-status" data-status={status}>
                        <svg viewBox="0 0 12 12" width="12" height="12" aria-hidden="true">
                            {#if status === 'idle'}<circle cx="6" cy="6" r="3.3" fill="none" stroke="currentColor" stroke-width="1.8" />
                            {:else if status === 'playing'}<path d="M3 1.5 10 6l-7 4.5Z" fill="currentColor" />
                            {:else}<path d="M2 6h8" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" />{/if}
                        </svg>
                        {statusLabels[status]}
                    </span>
                </div>
                <InfoCells label="房间信息" emphasizeFirst items={[labels[room.state], '房间 ' + room.id,
                    '游玩席 ' + room.seats + '/' + room.players, '观战 ' + room.watchers, '成员 ' + room.count + '/' + session.capacity]} /></div>
                <div class="game-row">
                    <button class="cut" disabled={room.state === 'full' || session.lobbyAction !== null} aria-busy={session.lobbyAction === 'join/'+room.id && !!session.sending.join}
                        onclick={() => session.join(room.id)}>进入房间</button>
                    {#if isAdminId(session.client?.credentials?.user_id)}
                        <button disabled={session.lobbyAction !== null} aria-busy={!!session.sending['close/'+room.id]}
                            onclick={() => session.closeFromLobby(room.id)}>关房</button>
                    {/if}
                </div></div>
        {:else}<p>{session.rooms.length ? '当前筛选下没有房间。' : '还没有房间。创建房间后，同服玩家就能在这里找到你。'}</p>{/each}
    </section>
    {#if session.client?.credentials}<details class="game-box"><summary>查看本服登录凭据</summary>
        <p>用户 ID <code>{session.client.credentials.user_id}</code></p>
        <label>本服身份令牌<input readonly value={session.client.credentials.token} aria-label="本服身份令牌" /></label>
    </details>{/if}
</div>

<style>
    .game-bar + .room-line { margin-block-start: 14px; }
    .room-title { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 12px; }
    .room-status { display: inline-flex; align-items: center; gap: 3px; color: var(--muted); font-size: 12px; white-space: nowrap; }
    .room-status[data-status="idle"] { color: #8af9ce; }
    .room-status[data-status="playing"] { color: #ffc29b; }
    .atmosphere {
        position:fixed; inset:0; z-index:-1; pointer-events:none;
        background:radial-gradient(ellipse at 75% 10%,#19283b,#050b10 75%);
    }
    .lobby-heading {display:flex; flex-wrap:wrap; align-items:center; gap:16px 34px; margin-bottom:20px;}
    .player-identity {margin-inline-start:auto;}
    .player-identity strong {font-size:18px;}
    .room-card {position:relative; isolation:isolate; min-height:clamp(198px,30dvh,360px); padding:clamp(18px,3vw,42px);
        background:#071220;
        border:1px solid #58758b; clip-path:polygon(0 0,100% 0,100% calc(100% - 28px),calc(100% - 28px) 100%,0 100%);
    }
    .room-card::before {content:''; position:absolute; inset:0; z-index:-1; background:linear-gradient(100deg,#02101af7,#07101fb8 30%,transparent 72%);}
    .room-card > svg {position:absolute; z-index:-1; width:100%; height:100%; pointer-events:none;}
    .room-copy {position:relative; display:grid; gap:10px; padding:0; text-shadow:0 2px 5px #001122;}
    .room-copy h2 {font-weight:700; font-size:clamp(26px,3vw,40px);}
    .room-copy p {margin:0; color:var(--ink); font-size:14px;}
    .room-copy small {font:600 11px var(--latin); letter-spacing:.3em; color:var(--accent);}
    .room-copy button {margin-top:10px; min-width:min(185px,100%); letter-spacing:.15em;}
    .directory {background:linear-gradient(110deg,#112434db,#09141ffe); border-top:1px solid var(--control-line);}
    .game-bar h2 {font-size:22px; border-left:4px solid var(--accent); padding-left:12px; font-weight:700;}
    .game-bar select {width:auto; font-size:14px;}
    .room-line button,.game-bar button {min-height:44px;}
    .room-line button {min-width:100px;}
    .room-line:last-child {padding-bottom:0;}
    .room-title strong {font-size:17px;}
    .room-status {font-size:13px; font-weight:600;}
    @media(max-width:780px) {
        .lobby-heading {display:grid;gap:10px;}
        .player-identity {margin:0;}
        .room-copy {background:#03091056; padding:12px; margin:-10px;}
        .room-copy p {font-size:13px;}
        .game-bar {gap:6px;}
        .game-bar h2 {width:100%;margin-bottom:6px;}
        .game-bar select {flex:1;}
        .room-line .game-row {width:100%;}
        .room-line button {flex:1;}
    }
</style>

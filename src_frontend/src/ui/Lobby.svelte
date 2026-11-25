<script lang="ts">
    import { onMount } from 'svelte';
    import ridge from '../../assets/moonridge.svg?no-inline';
    import { templates } from '../data/templates';
    import type { Session } from './session.svelte';
    import { isAdminId } from '../protocol/messages';
    import InfoCells from './InfoCells.svelte';
    let {session}: {session:Session} = $props();
    const labels: Record<string,string> = {seatable:'可入座', spectate_only:'仅观战', full:'已满'};
    const statusLabels = {idle:'空闲', playing:'游戏中', unavailable:'不可用'};
    let roomAction = $state<string|null>(null);
    async function act(key: string, send: () => Promise<unknown>) {
        if (roomAction !== null) return;
        roomAction = key;
        try { await send(); } finally { roomAction = null; }
    }
    const title = (preset:string|null) => preset ? templates[preset as keyof typeof templates]?.name ?? preset : '自定义板';
    onMount(() => {
        void session.directory();
        const timer = setInterval(() => { if (document.visibilityState === 'visible') void session.directory(); }, 1500);
        return () => clearInterval(timer);
    });
</script>
<div class="live-lobby">
    <header class="page-heading lobby-heading">
        <h1>游戏大厅</h1>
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
        <div class="artwork"><img src={ridge} alt="松林与月下狼影" width="600" height="322" /></div>
        <div class="room-copy"><h2>创建房间</h2><p>邀请同服玩家入座，选择板型与房规。</p>
            <button class="primary" aria-busy={!!session.sending.create_room} disabled={roomAction !== null} onclick={() => act('create_room', () => session.op('create_room'))}>创建房间</button></div>
    </section>
    <section class="game-box"><div class="game-bar"><h2>房间目录</h2><button aria-busy={!!session.sending.directory} onclick={() => session.directory(true)}>刷新房间</button></div>
        {#each session.rooms as room (room.id)}
            {@const status = room.state === 'full' ? 'unavailable' : room.running ? 'playing' : 'idle'}
            <div class="room-line" data-room-id={room.id}><div class="room-summary">
                <div class="room-title"><strong>{title(room.preset)}</strong>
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
                    <button disabled={room.state === 'full' || roomAction !== null} aria-busy={roomAction === 'join/'+room.id && !!session.sending.join}
                        onclick={() => act('join/'+room.id, () => session.join(room.id))}>进入房间</button>
                    {#if isAdminId(session.client?.credentials?.user_id)}
                        <button disabled={roomAction !== null} aria-busy={!!session.sending['close/'+room.id]}
                            onclick={() => act('close/'+room.id, () => session.closeFromLobby(room.id))}>关房</button>
                    {/if}
                </div></div>
        {:else}<p>还没有房间。创建房间后，同服玩家就能在这里找到你。</p>{/each}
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
    .room-status[data-status="idle"] { color: #466754; }
    .room-status[data-status="playing"] { color: #85543d; }
</style>

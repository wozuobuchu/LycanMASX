<script lang="ts">
    import { sceneHref } from '../data/game-art';
    import type { Pair } from '../protocol/messages';
    import type { Session } from './session.svelte';
    import { phaseNames, nightNames, seatName, seatList, factions, roleName } from './game-labels';
    import InfoCells from './InfoCells.svelte';
    import GameGlyph from './GameGlyph.svelte';
    let {pair,session,seconds}:{pair:Pair;session:Session;seconds:number|null}=$props();
    const room=$derived(pair.room), board=$derived(room.current_game), result=$derived(!board ? room.last_result : null);
    const night=$derived(board?.phase.startsWith('night') || ['collaboration','alchemy'].includes(board?.phase ?? ''));
    const scene=$derived(!board ? 'waiting' : night ? 'night' : 'day');
    const ready=$derived(room.members.filter(m=>m.seat!==null && m.ready && m.online).length);
    const missing=$derived(room.start_requirements);
    const conditions={empty_seats:'空座',offline_seats:'离线',unready_seats:'待准备'} as const;
    const outcomeNames:Record<string,string>={victory:'正常胜负',round_limit_draw:'已达 64 回合，本局平局',administrator_abort:'管理员中止',room_closed:'房间关闭',no_participants:'所有参赛者已离开',resource_failure:'服务端结算失败'};
</script>
<section class="phase-panel" class:live-phase={!!board} class:night data-scene={scene} data-phase={board?.phase} data-window={board?.window_id} data-step={board?.night_step}>
    <div class="landscape"><svg aria-hidden="true"><use href={sceneHref(scene)} width="100%" height="100%"/></svg>
        <div class="phase-copy"><small>{!board ? '准备阶段' : night ? '第 '+board.night+' 夜' : '第 '+board.day+' 天'}</small>
        <h2>{!board ? '等待开局' : phaseNames[board.phase] ?? board.phase}</h2>
        {#if board?.night_step}<span>{nightNames[board.night_step] ?? board.night_step}</span>{/if}</div></div>
    <div class="phase-strip">{#if board}
        <span>警徽　{board.badge_discarded ? '已销毁' : seatName(board.sheriff)}</span>
        {#if typeof board.bear_roared === 'boolean'}<span>最近黎明　{board.bear_roared ? '听到了熊的咆哮' : '未听到熊的咆哮'}</span>{/if}
        {#if board.speech}<span>发言　{seatName(board.speech.current)}　下一席 {seatName(board.speech.next)}</span>{/if}
        {#if seconds!==null}<time><GameGlyph name="clock" size={15}/>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</time>{/if}
    {:else}<span>已准备　<b>{ready} / {room.player_count}</b></span>{#if missing && !missing.satisfied}<details><summary>开局条件</summary><div>{#each Object.entries(conditions) as [key,label]}
        {@const seats=missing[key as keyof typeof conditions]}{#if seats.length}<p>{label}　{seatList(seats)}</p>{/if}{/each}</div></details>{/if}{/if}</div>
    {#if board?.vote || board?.speech || board?.candidates?.length}<div class="phase-details">
        {#if board.speech}顺序　{seatList(board.speech.order)}{/if}
        {#if board.vote}<span>{board.vote.kind==='sheriff' ? '警长' : '放逐'}{board.vote.round ? '重投' : '投票'}　{seatList(board.vote.candidates)}</span>
        {:else if board.candidates?.length}<span>候选　{seatList(board.candidates)}</span>{/if}</div>{/if}
    {#if !board}<div class="room-controls">{#each [['ready','准备'],['unready','取消准备'],['spectate','退座观战'],['start','开始发牌']] as [act,label]}
        {#if pair.self.actions.some(a=>a.action===act)}<button class:accent-button={act==='start' || act==='ready'} aria-busy={!!session.sending[act]} onclick={()=>session.command(act)}>{label}</button>{/if}{/each}</div>{/if}
</section>
{#if result?.outcome}
    {@const outcome = result.outcome}
    <details class="table-result" data-outcome={outcome.reason}><summary>查看上局结果</summary>
        <InfoCells label="结算结果" items={[outcomeNames[outcome.reason] ?? outcome.reason,
            ...(outcome.reason === 'victory' && result.participants.some(p=>p.user_id === pair.self.user_id)
                ? [outcome.winning_players?.includes(pair.self.user_id) ? '你获胜了' : '你未获胜'] : [])]} />
        {#if outcome.winning_factions?.length}<InfoCells label="胜利阵营" items={['胜利阵营', ...outcome.winning_factions.map(f=>factions[String(f)] ?? String(f))]} />{/if}
        <ol>{#each result.participants as p}{@const card = outcome.cards?.find(c=>c.user_id === p.user_id)}<li>{seatName(p.seat)} {p.display_name}
            {card ? ' '+roleName(card.role) : ''}{outcome.winning_players?.includes(p.user_id) ? ' 胜利' : ''}</li>{/each}</ol>
    </details>
{/if}

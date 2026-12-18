<script lang="ts">
    import ValleyScene from './scenes/ValleyScene.svelte';
    import ArchiveScene from './scenes/ArchiveScene.svelte';
    import type { Pair } from '../protocol/messages';
    import type { Session } from './session.svelte';
    import { phaseNames, nightNames, seatName, seatList } from './game-labels';
    import CelestialMirror from './table/CelestialMirror.svelte';
    import RoleCardArt from './RoleCardArt.svelte';
    import { roles, type RoleId } from '../data/catalog';
    import EventStage from './table/EventStage.svelte';
    import PhaseGlass from './table/PhaseGlass.svelte';
    import GameGlyph from './GameGlyph.svelte';
    import JudgeBanner from './JudgeBanner.svelte';
    import { periodOf } from './judge-events';
    import type { Announcement } from './judge-playback';
    import type { DeckLock } from './deck-lock.svelte';
    let {pair,session,seconds,announcement,lock}:{lock?:DeckLock;pair:Pair;session:Session;seconds:number|null;announcement:Announcement|null}=$props();
    const room=$derived(pair.room), board=$derived(room.current_game);
    const night=$derived(board && periodOf(board)?.startsWith('night/'));
    const result = $derived(!board && room.last_result?.outcome);
    const cards = $derived(result && result.cards ? result.cards.filter(c=>Object.hasOwn(roles,c.role)) : []);
    const speaker = $derived(board?.participants.find(p=>p.seat===board?.speaker));
    const voted = $derived(board?.vote?.candidates ?? []);
    const verdict = $derived(result && result.reason==='round_limit_draw' ? '平局'
        : result && result.reason==='victory' && room.last_result?.participants.some(p=>p.user_id===pair.self.user_id)
            ? (result.winning_players?.includes(pair.self.user_id) ? '胜利' : '落败') : '终局回顾');
    const scene=$derived(result ? 'result' : !board ? 'waiting' : night ? 'night' : 'day');
    const ready=$derived(room.members.filter(m=>m.seat!==null && m.ready && m.online).length);
    const lights=$derived(Array.from({length:room.player_count},(_,seat)=>room.members.some(m=>m.seat===seat && m.ready && m.online)));
    let windowId=$state<string>();
    let duration=$state(0);
    $effect(()=>{
        if (windowId!==board?.window_id) {
            windowId=board?.window_id;
            duration=seconds ?? 0;
        } else if (seconds!==null && seconds>duration) duration=seconds;
    });
    const missing=$derived(room.start_requirements);
    const controls=[['spectate','退座观战'],['ready','准备'],['unready','取消准备'],['start','开始发牌']] as const;
    const available=$derived(controls.filter(([act])=>pair.self.actions.some(a=>a.action===act)));
    const conditions={empty_seats:'空座',offline_seats:'离线',unready_seats:'待准备'} as const;
</script>
<section class="phase-panel" class:live-phase={!!board} class:night data-scene={scene} data-phase={board?.phase} data-window={board?.window_id} data-step={board?.night_step}>
    <div class="landscape">
        <div class="lens">
            {#if scene==='waiting' || scene==='result'}<ArchiveScene view="table"/>{:else}<div class="valley-frame"><ValleyScene night={!!night}/></div>{/if}
            <PhaseGlass/>
        </div>
        <CelestialMirror candidates={voted} ready={lights} {duration} {seconds} night={!!night}/>
        {#if cards.length && announcement?.motion!=='reveal'}
            <div class="final-fan" aria-hidden="true">
                {#each cards as card,i}
                    <span style:--spread={((i/(cards.length-1 || 1))-.5)*70+'deg'}>
                        <RoleCardArt role={card.role as RoleId} emblemFallback/>
                    </span>
                {/each}
            </div>
        {/if}
        <EventStage {speaker} item={announcement}/>
        <div class="phase-copy"><small>{result ? '对局结算' : !board ? '准备阶段' : night ? '第 '+board.night+' 夜' : '第 '+board.day+' 天'}</small>
        <h2>{result ? verdict : !board ? '等待开局' : phaseNames[board.phase] ?? board.phase}</h2>
        {#if result}<span>等待下一局</span>{/if}
        {#if board?.night_step}<span>{nightNames[board.night_step] ?? board.night_step}</span>{/if}
            {#if seconds!==null}<time class:urgent={seconds <= 15}><GameGlyph name="clock" size={15}/>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</time>{/if}
        </div>
        <JudgeBanner item={announcement}/>
    </div>
    <div class="phase-strip">{#if board}
        <span>警徽　{board.badge_discarded ? '已销毁' : seatName(board.sheriff)}</span>
        {#if typeof board.bear_roared === 'boolean'}<span>最近黎明　{board.bear_roared ? '听到了熊的咆哮' : '未听到熊的咆哮'}</span>{/if}
        {#if board.speech}<span>发言　{seatName(board.speech.current)}　下一席 {seatName(board.speech.next)}</span>{/if}
    {:else}
        <span class="ready-count">已准备 <b>{ready} / {room.player_count}</b></span>
        <button class="check-start" popovertarget="requirements">开局条件 <span aria-hidden="true">{missing?.satisfied ? '✓' : '⌃'}</span></button>
        <div id="requirements" popover="auto" aria-label="开局条件">
            <strong>开局条件</strong>
            {#if !missing}<p>正在同步房间信息</p>
            {:else if missing.satisfied}<p>全员已就绪，等待房主发牌</p>
            {:else}
                {#each Object.entries(conditions) as [key,label]}
                    {@const seats=missing[key as keyof typeof conditions]}
                    {#if seats.length}<p><b>{label}</b>{#each seats as seat}<span>{seatName(seat)}</span>{/each}</p>{/if}
                {/each}
            {/if}
        </div>
    {/if}</div>
    {#if board?.vote || board?.speech || board?.candidates?.length}<div class="phase-details">
        {#if board.speech}顺序　{seatList(board.speech.order)}{/if}
        {#if board.vote}<span>{board.vote.kind==='sheriff' ? '警长' : '放逐'}{board.vote.round ? '重投' : '投票'}　{seatList(board.vote.candidates)}</span>
        {:else if board.candidates?.length}<span>候选　{seatList(board.candidates)}</span>{/if}</div>{/if}
    {#if !board}
        <div class="room-controls">
            {#each available as [act,label]}
                <button data-op={act} class:accent-button={act==='start' || act==='ready'} aria-busy={!!session.sending[act]}
                    onclick={()=>session.command(act, act==='start' && lock?.card
                        ? {locked_role:lock.card.role,observed_version:lock.card.observedVersion} : {})}>{label}</button>
            {:else}
                <small>{pair.self.actions.some(a=>a.action==='sit') ? '选择空座入席' : '观战中'}</small>
            {/each}
        </div>
    {/if}
</section>

<style>
    .final-fan {position:absolute; pointer-events:none; inset:20% 19% 57%; display:flex; justify-content:center;}
    .final-fan span {height:100%; aspect-ratio:2/3; position:absolute; transform-origin:50% 232%; transform:rotate(var(--spread));}
    .final-fan ~ .phase-copy {z-index:1;}
    .landscape:has(.final-fan):has(:global(.bulletin)) .phase-copy {align-self:center; padding-top:16%;}
    @media(prefers-reduced-motion:no-preference) {
        .landscape:has(:global([data-motion=end])) .final-fan span {animation:spread 1.9s cubic-bezier(.18,.76,.24,1) both;}
        @keyframes spread {from {transform:rotate(0) scale(.65);opacity:.2;} 68% {transform:rotate(var(--spread));opacity:1;}}
    }
    @container table (width < 900px) {
        .final-fan {inset:14px 0 auto 50%; height:min(14cqw,50px); align-self:start;}
        /* Keep the last public cue below the result instead of covering the hand. */
        .landscape:has(.final-fan):has(:global(.bulletin)) {grid-template-rows:92px auto;}
        .landscape:has(.final-fan):has(:global(.bulletin)) .phase-copy {display:grid; gap:3px; width:49%; padding:4px 8px; align-self:center;}
    }
</style>

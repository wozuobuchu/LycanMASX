<script lang="ts">
    import { defaultText as base } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { localized, t } from '../i18n/ui.ts';
    import ValleyScene from './scenes/ValleyScene.svelte';
    import ArchiveScene from './scenes/ArchiveScene.svelte';
    import type { Pair } from '../protocol/messages';
    import type { GameSession } from '../session/game-session.svelte';
    import { phaseNamesKeys, nightNamesKeys, referenceSeat, seatName, seatList } from './game-labels';
    import CelestialMirror from './table/CelestialMirror.svelte';
    import RoleCardArt from './RoleCardArt.svelte';
    import { roles, type RoleId } from './catalog.ts';
    import EventStage from './table/EventStage.svelte';
    import PhaseGlass from './table/PhaseGlass.svelte';
    import GameGlyph from './GameGlyph.svelte';
    import { periodOf } from './judge-events';
    import type { Announcement } from './judge-playback';
    import type { DeckLock } from './deck-lock.svelte';
    let {compact,pair,session,seconds,announcement,lock}:{compact:boolean;lock?:DeckLock;pair:Pair;session:GameSession;seconds:number|null;announcement:Announcement|null}=$props();
    const mirrorId=$props.id();
    const room=$derived(pair.room), board=$derived(room.current_game);
    const night=$derived(board && periodOf(board)?.startsWith('night/'));
    const result = $derived(!board && room.last_result?.outcome);
    const cards = $derived(result && result.cards ? result.cards.filter(c=>Object.hasOwn(roles,c.role)) : []);
    const speaker = $derived(board?.participants.find(p=>p.seat===board?.speaker));
    const voted = $derived(board?.vote?.candidates ?? []);
    const participated = $derived(result && result.reason==='victory' && room.last_result?.participants.some(p=>p.user_id===pair.self.user_id));
    const verdict = $derived(result && result.reason==='round_limit_draw' ? t('draw')
        : result && participated
            ? (result.winning_players?.includes(pair.self.user_id) ? t('won') : t('lost')) : t('recap'));
    const scene=$derived(result ? 'result' : !board ? 'waiting' : night ? 'night' : 'day');
    const readySeats=$derived(new Set(room.members.filter(m=>m.seat!==null && m.ready && m.online).map(m=>m.seat)));
    const lights=$derived(Array.from({length:room.player_count},(_,seat)=>readySeats.has(seat)));
    let windowId=$state<string>();
    let duration=$state(0);
    $effect(()=>{
        if (windowId!==board?.window_id) {
            windowId=board?.window_id;
            duration=seconds ?? 0;
        } else if (seconds!==null && seconds>duration) duration=seconds;
    });
    const missing=$derived(room.start_requirements);
    const controls=[['spectate','toAudience'],['ready','readyAction'],['unready','cancelReady'],['start','deal']] as const;
    const available=$derived(controls.filter(([act])=>pair.self.actions.some(a=>a.action===act)));
    const conditions=localized({empty_seats:'empty', offline_seats:'offline', unready_seats:'unreadySeats'});
</script>
<section class={['phase-panel', { 'live-phase': !!board, night }]} data-scene={scene}
    data-phase={board?.phase} data-window={board?.window_id} data-step={board?.night_step}>
    <div class="landscape" style:--mirror-clip={`url(#${mirrorId}-clip)`} data-cue={announcement?.motion}>
        <div class="lens">
            {#if scene==='waiting' || scene==='result'}<ArchiveScene view="table"/>{:else}<div class="valley-frame"><ValleyScene night={!!night}/></div>{/if}
            <PhaseGlass/>
        </div>
        <CelestialMirror id={mirrorId} {compact} candidates={voted} ready={lights} {duration} {seconds} night={!!night}/>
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
        <div class="phase-copy"><small>{#if !board}<Caption id={result ? 'results':'setup'}/>{:else}<Caption value={night ? t('nightNumber',{night:board.night}) : t('dayNumber',{day:board.day})} sample={base('dayNumber',{day:night ? board.night : board.day})}/>{/if}</small>
        <h2>{#if result}<Caption value={verdict} sample={base(participated || result.reason==='round_limit_draw' ? 'won' : 'recap')}/>{:else if !board}<Caption id="waiting"/>{:else if Object.hasOwn(phaseNamesKeys,board.phase)}<Caption id={phaseNamesKeys[board.phase as keyof typeof phaseNamesKeys]}/>{:else}{board.phase}{/if}</h2>
        {#if result}<span><Caption id="nextGame"/></span>{/if}
        {#if board?.night_step}<span>{#if Object.hasOwn(nightNamesKeys,board.night_step)}<Caption id={nightNamesKeys[board.night_step as keyof typeof nightNamesKeys]}/>{:else}{board.night_step}{/if}</span>{/if}
            {#if seconds!==null}
                <time class={{ urgent: seconds <= 15 }}><GameGlyph name="clock" size={15}/>{Math.floor(seconds/60)}:{String(seconds%60).padStart(2,'0')}</time>
            {/if}
        </div>
    </div>
    <div class="phase-strip">{#if board}
        <span><Caption value={t('badge',{holder:board.badge_discarded ? t('destroyed') : seatName(board.sheriff)})} sample={base('badge',{holder:board.badge_discarded ? base('destroyed') : referenceSeat(board.sheriff)})}/></span>
        {#if typeof board.bear_roared === 'boolean'}<span><Caption sample={base('lastDawn',{roar:base('noRoar')})} value={t('lastDawn',{roar:board.bear_roared ? t('bearRoared') : t('noRoar')})}/></span>{/if}
        {#if board.speech}<span><Caption sample={base('nowNext',{current:referenceSeat(board.speech.current),next:referenceSeat(board.speech.next)})} value={t('nowNext',{current:seatName(board.speech.current), next:seatName(board.speech.next)})}/></span>{/if}
    {:else}
        <span class="ready-count"><Caption id="playerReady"/> <b>{readySeats.size} / {room.player_count}</b></span>
        <button class="check-start" popovertarget="requirements"><Caption id="requirements"/><span aria-hidden="true">{missing?.satisfied ? '✓' : '⌃'}</span></button>
        <div id="requirements" popover="auto" aria-label={t('requirements')}>
            <strong><Caption id="requirements"/></strong>
            {#if !missing}<p>{t('syncingRoom')}</p>
            {:else if missing.satisfied}<p>{t('readyWaitingForHost')}</p>
            {:else}
                {#each Object.entries(conditions) as [key,label]}
                    {const seats = $derived(missing[key as keyof typeof conditions])}
                    {#if seats.length}<p><b>{label}</b>{#each seats as seat}<span>{seatName(seat)}</span>{/each}</p>{/if}
                {/each}
            {/if}
        </div>
    {/if}</div>
    {#if board?.vote || board?.speech || board?.candidates?.length}<div class="phase-details">
        {#if board.speech}<Caption wrap value={t('order', {order:seatList(board.speech.order)})} sample={base('order',{order:board.speech.order.map(referenceSeat).join('、')})}/>{/if}
        {#if board.vote}<span><Caption wrap value={(board.vote.kind==='sheriff' ? t('sheriffRole') : t('exile'))+(board.vote.round ? t('revote') : t('vote'))+'　'+seatList(board.vote.candidates)} sample={base(board.vote.kind==='sheriff' ? 'sheriffRole' : 'exile')+base(board.vote.round ? 'revote' : 'vote')+'　'+board.vote.candidates.map(referenceSeat).join('、')}/></span>
        {:else if board.candidates?.length}<span><Caption wrap value={t('options', {seats:seatList(board.candidates)})} sample={base('options',{seats:board.candidates.map(referenceSeat).join('、')})}/></span>{/if}</div>{/if}
    {#if !board}
        <div class="room-controls">
            {#each available as [act,label]}
                <button data-op={act} class={{ 'accent-button': act==='start' || act==='ready' }} aria-busy={!!session.sending[act]}
                    onclick={()=>session.command(act, act==='start' && lock?.card
                        ? {locked_role:lock.card.role,observed_version:lock.card.observedVersion} : {})}><Caption id={label}/></button>
            {:else}
                <small><Caption id={pair.self.actions.some(a=>a.action==='sit') ? 'chooseASeat' : 'watchingNow'}/></small>
            {/each}
        </div>
    {/if}
</section>

<style>
    .final-fan {position:absolute; pointer-events:none; inset:20% 19% 57%; display:flex; justify-content:center;}
    .final-fan span {height:100%; aspect-ratio:2/3; position:absolute; transform-origin:50% 232%; transform:rotate(var(--spread));}
    .final-fan ~ .phase-copy {z-index:1;}
    @media(prefers-reduced-motion:no-preference) {
        .landscape[data-cue=end] .final-fan span {animation:spread 1.9s cubic-bezier(.18,.76,.24,1) both;}
        @keyframes spread {from {transform:rotate(0) scale(.65);opacity:.2;} 68% {transform:rotate(var(--spread));opacity:1;}}
    }
    @container table (width < 900px) {
        .final-fan {inset:14px 0 auto 50%; height:min(14cqw,50px); align-self:start;}
        .landscape:has(.final-fan) .phase-copy {width:49%;}
    }
</style>

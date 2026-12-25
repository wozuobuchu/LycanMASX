<script lang="ts">
    import { getConfirm } from './overlays';
    const confirmAction=getConfirm();
    import { defaultText as base } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { localized, t } from '../i18n/ui.ts';
    import { playerAvatarHref, vacantSeat, cardBack, seatStates } from '../data/game-art';
    import { roles as baseRoles } from '../data/catalog.ts';
    import { roles, type RoleId } from './catalog.ts';
    import type { Member, Pair, Participant } from '../protocol/messages';
    import type { GameSession } from '../session/game-session.svelte';
    import type { TableTurn } from './table-turn.svelte';
    import GameGlyph from './GameGlyph.svelte';
    import IdentityStamp from './IdentityStamp.svelte';
    import SeatNumber from './table/SeatNumber.svelte';
    import { identityMarks, type IdentityMark, type SeatMarks } from './seat-marks.svelte';
    import RoleEmblem from './RoleEmblem.svelte';
    import type { Announcement } from './judge-playback';
    let {number,member,player,pair,session,turn,marks,expired,announcement}:{number:number|null;member?:Member;player?:Participant;
        pair:Pair;session:GameSession;turn:TableTurn;marks?:SeatMarks;expired:boolean;announcement?:Announcement|null}=$props();
    const userId=$derived(player?.user_id ?? member?.user_id);
    const self=$derived(member?.user_id===pair.self.user_id), name=$derived(player?.display_name ?? member?.name ?? t('empty'));
    const hand=$derived(pair.self.current_game);
    const face=$derived((self ? hand?.role : undefined) ?? player?.role);
    const wolfLabels = localized({mutual:'packAlly', known:'knownWolf'});
    const wolf=$derived.by(()=>{
        if (!player || !hand || player.seat===hand.seat) return;
        if (Array.isArray(hand.mutual_wolves) && hand.mutual_wolves.includes(player.seat)) return 'mutual' as const;
        if (Array.isArray(hand.known_wolves) && hand.known_wolves.includes(player.seat)) return 'known' as const;
    });
    const seatState=$derived(player && !player.alive ? 'out' : member && !member.online ? 'offline' : !member ? 'empty' :
        number===null ? 'seated' : pair.room.current_game?.speaker===number ? 'speaking' : pair.room.running ? 'alive' : member.ready ? 'ready' : 'seated');
    const sit=$derived(number!==null && number!==pair.self.seat && pair.self.actions.some(a=>a.action==='sit' && a.seats?.includes(number!)));
    const eligible=$derived(number!==null && turn.eligible(number) && !expired);
    const selected=$derived(number!==null && turn.picked(number));
    const kick=$derived(pair.self.room_operations.find(o=>o.op==='kick_member' && member && o.target_ids?.includes(member.user_id)));
    const mark=$derived(player && marks?.get(player.user_id));
    const menu=$derived(member ? 'member-menu-'+member.user_id : 'seat-mark-menu-'+number);
    let menuPanel=$state<HTMLDivElement>();
    function setMark(value:IdentityMark | null) {
        if (!player || !marks) return;
        // Close before clearing disables the focused button.
        menuPanel?.hidePopover();
        marks.set(player.user_id,value);
    }
    async function remove() {
        if (!member || !kick) return;
        const feed=session.client?.feed, before=pair, target=member, op=kick.op;
        const {user_id:target_id,name,seat}=target;
        if (!await confirmAction(()=>t('remove',{seat:seat===null ? t('spectator') : t('seatLabel',{seat}),name}))) return;
        // The audience row may have been destroyed while the app-level dialog was open.
        if (!feed || session.client?.feed!==feed || !feed.permitsRoomOperation(before,op,target)) return;
        void session.perform(op+'/'+target_id,(c,progress)=>session.roomWrite(c,op,{target_id},progress));
    }
</script>
<article class={['seat', {
    own: self, watcher: number === null, selected, eligible, vacant: !member && !player,
    speaking: seatState === 'speaking', out: seatState === 'out'
}]} aria-label={(number===null ? t('spectator') : t('seatLabel', {seat:number}))+' '+name}>
    {#if number!==null}
        <span aria-hidden="true" class="facet" style:--offset={-(number*1.71)+'s'}></span>
        <svg class="silver-cut" aria-hidden="true" preserveAspectRatio="none" viewBox="0 0 300 120" fill="currentColor">
            <path opacity=".42" d="M0 23 85 1 67 7 114 118 86 93 31 120 44 109 16 105 33 94Z"/>
            <path opacity=".66" d="M3 31 12 14 67 7ZM26 100 103 81 54 102 32 115 45 102Z"/>
            <path d="M39 12 138 0 87 9 101 54 69 11ZM244 110 300 82 272 104Z"/>
        </svg>
    {/if}
    {#if announcement && number!==null && announcement.seats.includes(number)}
        {#key announcement}
            <span aria-hidden="true" data-motion={announcement.motion}
                class={['judge-mark', { receiver: announcement.motion === 'transfer' && announcement.seats[1] === number }]}></span>
        {/key}
    {/if}
    <div class="seat-head"><b>{#if number===null}{t('watching')}{:else}<SeatNumber seat={number}/>{/if}</b>
        {#if number!==null && pair.room.current_game?.sheriff===number}<span class="badge" aria-label={t('sheriffRole')} title={t('sheriffRole')} role="img">✧</span>{/if}
        {#if mark}
            <span class="seat-mark" role="img" aria-label={t('myMark', {mark:mark.label})} title={t('myMark', {mark:mark.label})}><IdentityStamp {mark} compact/></span>
        {/if}
        {#if member || player}
            <button class="member-more icon-button" aria-label={t('managePlayer', {name})} popovertarget={menu}><GameGlyph name="more"/></button>
            <div class={['table-menu', { 'mark-menu': player && marks }]} id={menu} bind:this={menuPanel} popover="auto">
                {#if player && marks}
                    <div class="mark-heading"><strong><Caption id="roleMark"/></strong><small><Caption id="private"/></small></div>
                    <div class="mark-options" role="group" aria-label={t('roleMark')}>
                        {#each identityMarks as option}
                            <button aria-label={t('markAs', {mark:option.label})} aria-pressed={mark?.id===option.id} onclick={()=>setMark(option)}>
                                <IdentityStamp mark={option}/>
                            </button>
                        {/each}
                    </div>
                {/if}
                <div class="menu-actions">
                    {#if player && marks}
                        <button disabled={!mark} onclick={()=>setMark(null)}><Caption id="clearMark"/></button>
                    {/if}
                    {#if member}
                        <button disabled={!kick} aria-busy={!!kick && !!session.sending[kick.op+'/'+member.user_id]} onclick={remove} popovertarget={menu} popovertargetaction="hide"><Caption id={kick && pair.room.running ? 'removePlayer':'kick'}/></button>
                    {/if}
                </div>
            </div>
        {/if}</div>
    <div class="seat-body">
        <span class={{ 'image-splinter': number !== null }} aria-hidden="true">
            {#if !member && !player}
                <svg class="join" viewBox="0 0 64 64"><use href={vacantSeat}/></svg>
            {:else}
                <svg class="animal" viewBox="0 0 64 64"><use href={playerAvatarHref(userId!, player?.avatar ?? member?.avatar)}/></svg>
            {/if}
        </span>
        <div class="seat-person"><strong title={name}>{#if member || player}{name}{:else}<Caption id="empty"/>{/if}</strong>{#if member || player}<small class="status"><GameGlyph name={seatState} size={13}/><Caption value={(number===null && member?.online ? t('watchingNow') : seatStates[seatState])+(self ? t('me') : '')+(member && !member.online && seatState!=='offline' ? t('offlineSuffix') : '')}
                sample={base(number===null && member?.online ? 'watchingNow' : seatState==='ready' ? 'playerReady' : seatState)+(self ? base('me') : '')+(member && !member.online && seatState!=='offline' ? base('offlineSuffix') : '')}/></small>{/if}</div></div>
    {#if number!==null && player}<div class="face">{#if face && Object.hasOwn(roles,face)}<RoleEmblem role={face as RoleId}/><Caption sample={baseRoles[face as RoleId].name} value={roles[face as RoleId].name}/>
        {:else if wolf}<GameGlyph name="wolf_attack" size={15}/><Caption value={wolfLabels[wolf]} sample={base(wolf==='mutual'?'packAlly':'knownWolf')}/>
        {:else}<img src={cardBack} alt=""/><Caption id="hidden"/>{/if}</div>{/if}
    {#if eligible && number!==null}<button class="seat-hit" data-target-seat={number} aria-label={t('selectSeat', {seat:number, name})} aria-pressed={selected} onclick={()=>turn.toggle(number!)}><span>{selected ? '✓' : ''}</span></button>
    {:else if sit}<button class="seat-hit sit" data-sit={number} aria-label={t('joinSeat', {seat:number})} aria-busy={!!session.sending['sit/'+number]} onclick={()=>session.command('sit',{seat:number},'sit/'+number)}><span><Caption id="sit"/></span></button>{/if}
</article>

<script lang="ts">
    import { playerAvatarHref, cardBack, seatStates } from '../data/game-art';
    import { roles, type RoleId } from '../data/catalog';
    import type { Member, Pair, Participant } from '../protocol/messages';
    import type { Session } from './session.svelte';
    import type { TableTurn } from './table-turn.svelte';
    import GameGlyph from './GameGlyph.svelte';
    import IdentityStamp from './IdentityStamp.svelte';
    import { identityMarks, type IdentityMark, type SeatMarks } from './seat-marks.svelte';
    import RoleEmblem from './RoleEmblem.svelte';
    import type { Announcement } from './judge-playback';
    let {number,member,player,pair,session,turn,marks,expired,announcement}:{number:number|null;member?:Member;player?:Participant;
        pair:Pair;session:Session;turn:TableTurn;marks?:SeatMarks;expired:boolean;announcement?:Announcement|null}=$props();
    const userId=$derived(player?.user_id ?? member?.user_id);
    const self=$derived(member?.user_id===pair.self.user_id), name=$derived(player?.display_name ?? member?.name ?? '空座');
    const hand=$derived(pair.self.current_game);
    const face=$derived((self ? hand?.role : undefined) ?? player?.role);
    const wolfLabel=$derived.by(()=>{
        if (!player || !hand || player.seat===hand.seat) return '';
        if (Array.isArray(hand.mutual_wolves) && hand.mutual_wolves.includes(player.seat)) return '互认狼队友';
        if (Array.isArray(hand.known_wolves) && hand.known_wolves.includes(player.seat)) return '已知狼人';
        return '';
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
    function remove() {
        if (!member || !kick || !confirm('确认踢出'+(number===null ? '观战席' : number+' 号席')+'「'+member.name+'」？')) return;
        const op=kick.op, target_id=member.user_id;
        void session.perform(op+'/'+target_id,(c,progress)=>session.roomWrite(c,op,{target_id},progress));
    }
</script>
<article class="seat" class:own={self} class:watcher={number===null} class:selected class:eligible class:vacant={!member && !player} class:speaking={seatState==='speaking'} class:out={seatState==='out'} aria-label={(number===null ? '观战席' : number+' 号席')+' '+name}>
    {#if number!==null}<span aria-hidden="true" class="facet" style:--offset={-(number*1.71)+'s'}></span>{/if}
    {#if announcement && number!==null && announcement.seats.includes(number)}
        {#key announcement}<span aria-hidden="true" class="judge-mark" data-motion={announcement.motion}
            class:receiver={announcement.motion==='transfer' && announcement.seats[1]===number}></span>{/key}
    {/if}
    <div class="seat-head"><b>{number===null ? '观战' : String(number).padStart(2,'0')+' 席'}</b>
        {#if number!==null && pair.room.current_game?.sheriff===number}<span class="badge" aria-label="警长" title="警长" role="img">✧</span>{/if}
        {#if mark}
            <span class="seat-mark" role="img" aria-label={'我的标记：'+mark.label} title={'我的标记：'+mark.label}><IdentityStamp {mark} compact/></span>
        {/if}
        {#if member || player}
            <button class="member-more icon-button" aria-label={'管理成员 '+name} popovertarget={menu}><GameGlyph name="more"/></button>
            <div class="table-menu" class:mark-menu={player && marks} id={menu} bind:this={menuPanel} popover="auto">
                {#if player && marks}
                    <div class="mark-heading"><strong>身份标记</strong><small>仅自己可见</small></div>
                    <div class="mark-options" role="group" aria-label="身份标记">
                        {#each identityMarks as option}
                            <button aria-label={'标为'+option.label} aria-pressed={mark?.id===option.id} onclick={()=>setMark(option)}>
                                <IdentityStamp mark={option}/>
                            </button>
                        {/each}
                    </div>
                {/if}
                <div class="menu-actions">
                    {#if player && marks}
                        <button disabled={!mark} onclick={()=>setMark(null)}>清除标记</button>
                    {/if}
                    {#if member}
                        <button disabled={!kick} aria-busy={!!kick && !!session.sending[kick.op+'/'+member.user_id]} onclick={remove} popovertarget={menu} popovertargetaction="hide">{kick && pair.room.running ? '强制踢出' : '踢出'}</button>
                    {/if}
                </div>
            </div>
        {/if}</div>
    <div class="seat-body">{#if !member && !player}<GameGlyph name="empty" size={25}/>{:else}<svg class="animal" viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref(userId!, player?.avatar ?? member?.avatar)}/></svg>{/if}
        <div class="seat-person"><strong>{name}</strong>{#if member || player}<small class="status"><GameGlyph name={seatState} size={13}/>{number===null && member?.online ? '观战中' : seatStates[seatState]}{self ? ' 我' : ''}{member && !member.online && seatState!=='offline' ? ' 离线' : ''}</small>{/if}</div></div>
    {#if number!==null && player}<div class="face">{#if face && Object.hasOwn(roles,face)}<RoleEmblem role={face as RoleId}/>{roles[face as RoleId].name}
        {:else if wolfLabel}<GameGlyph name="wolf_attack" size={15}/>{wolfLabel}
        {:else}<img src={cardBack} alt=""/>未亮牌{/if}</div>{/if}
    {#if eligible && number!==null}<button class="seat-hit" data-target-seat={number} aria-label={'选择 '+number+' 号席 '+name} aria-pressed={selected} onclick={()=>turn.toggle(number!)}><span>{selected ? '✓' : ''}</span></button>
    {:else if sit}<button class="seat-hit sit" data-sit={number} aria-label={'入座 '+number+' 号席'} aria-busy={!!session.sending['sit/'+number]} onclick={()=>session.command('sit',{seat:number},'sit/'+number)}><span>入座</span></button>{/if}
</article>

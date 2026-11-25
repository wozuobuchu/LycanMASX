<script lang="ts">
    import { playerAvatarHref, cardBack, seatStates } from '../data/game-art';
    import { roles, type RoleId } from '../data/roles';
    import type { Member, Pair, Participant } from '../protocol/messages';
    import type { Session } from './session.svelte';
    import type { TableTurn } from './table-turn.svelte';
    import GameGlyph from './GameGlyph.svelte';
    import RoleEmblem from './RoleEmblem.svelte';
    let {number,member,player,pair,session,turn,expired}:{number:number|null;member?:Member;player?:Participant;
        pair:Pair;session:Session;turn:TableTurn;expired:boolean}=$props();
    const userId=$derived(player?.user_id ?? member?.user_id);
    const self=$derived(member?.user_id===pair.self.user_id), name=$derived(player?.display_name ?? member?.name ?? '空座');
    const face=$derived((self ? pair.self.current_game?.role : undefined) ?? player?.role);
    const state=$derived(player && !player.alive ? 'out' : member && !member.online ? 'offline' : !member ? 'empty' :
        number===null ? 'seated' : pair.room.current_game?.speaker===number ? 'speaking' : pair.room.running ? 'alive' : member.ready ? 'ready' : 'seated');
    const sit=$derived(number!==null && number!==pair.self.seat && pair.self.actions.some(a=>a.action==='sit' && a.seats?.includes(number!)));
    const eligible=$derived(number!==null && turn.eligible(number) && !expired);
    const selected=$derived(number!==null && turn.picked(number));
    const kick=$derived(pair.self.room_operations.find(o=>(o.op==='kick_member' || o.op==='force_kick') && member && o.target_ids?.includes(member.user_id)));
    const menu=$derived('member-menu-'+member?.user_id);
    function remove() {
        if (!member || !kick || !confirm('确认踢出'+(number===null ? '观战席' : number+' 号席')+'「'+member.name+'」？')) return;
        const op=kick.op, target_id=member.user_id;
        void session.perform(op+'/'+target_id,(c,progress)=>session.roomWrite(c,op,{target_id},progress));
    }
</script>
<article class="seat" class:watcher={number===null} class:selected class:eligible class:vacant={!member && !player} class:speaking={state==='speaking'} class:out={state==='out'} aria-label={(number===null ? '观战席' : number+' 号席')+' '+name}>
    <div class="seat-head"><b>{number===null ? '观战' : String(number).padStart(2,'0')+' 席'}</b>
        {#if member}<button class="member-more icon-button" aria-label={'管理成员 '+name} popovertarget={menu}><GameGlyph name="more"/></button>
            <div class="table-menu" id={menu} popover="auto"><button disabled={!kick} aria-busy={!!kick && !!session.sending[kick.op+'/'+member.user_id]} onclick={remove} popovertarget={menu} popovertargetaction="hide">{kick?.op==='force_kick' ? '强制踢出' : '踢出'}</button></div>{/if}</div>
    <div class="seat-body">{#if !member && !player}<GameGlyph name="empty" size={25}/>{:else}<svg class="animal" viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref(userId!, player?.avatar ?? member?.avatar)}/></svg>{/if}
        <div class="seat-person"><strong>{name}</strong>{#if member || player}<small class="status"><GameGlyph name={state} size={13}/>{number===null && member?.online ? '观战中' : seatStates[state]}{self ? ' 我' : ''}{member && !member.online && state!=='offline' ? ' 离线' : ''}</small>{/if}</div></div>
    {#if number!==null && player}<div class="face">{#if face && Object.hasOwn(roles,face)}<RoleEmblem role={face as RoleId}/>{roles[face as RoleId].name}
        {:else}<img src={cardBack} alt=""/>未亮牌{/if}</div>{/if}
    {#if eligible && number!==null}<button class="seat-hit" data-target-seat={number} aria-label={'选择 '+number+' 号席 '+name} aria-pressed={selected} onclick={()=>turn.toggle(number!)}><span>{selected ? '✓' : ''}</span></button>
    {:else if sit}<button class="seat-hit sit" data-sit={number} aria-label={'入座 '+number+' 号席'} aria-busy={!!session.sending['sit/'+number]} onclick={()=>session.command('sit',{seat:number},'sit/'+number)}><span>入座</span></button>{/if}
</article>

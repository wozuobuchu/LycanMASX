<script lang="ts">
    import type { Snippet } from 'svelte';
    import type { Session } from '../session.svelte';
    import type { Announcement } from '../judge-playback';
    import type { TableTurn } from '../table-turn.svelte';
    import { knowledgeText } from '../judge-events';
    import { actions } from '../game-labels';
    import JudgeBanner from '../JudgeBanner.svelte';
    import TurnCard from '../TurnCard.svelte';
    import ActionReceipt from '../ActionReceipt.svelte';
    let { hand, turn, session, expired, openChat, notice }: {
        hand:Snippet; turn:TableTurn; session:Session; expired:boolean; openChat:()=>void; notice:Announcement|null;
    }=$props();
    const game = $derived(session.pair?.room.current_game);
    const lastSkill = $derived(session.pair?.self.current_game?.knowledge?.filter(row=>row.kind==='skill_choice').at(-1));
</script>

<div class="player-dock" class:acting={!!turn.active}>
    {@render hand()}
    {#if turn.active}
        <div class="turn-slot">
            <TurnCard {turn} {session} {expired} {openChat}/>
            {#if session.actionStatus?.state==='accepted'}
                {@const previous=actions[session.actionStatus.key.split('/')[0]] ?? '操作'}
                <div class="turn-receipt" role="status" data-submit-state="accepted" title={previous}>
                    上次<span> · {previous} </span>已提交
                </div>
            {:else}
                <ActionReceipt {session}/>
            {/if}
        </div>
    {:else if game || session.actionStatus}
        <div class="dock-rest">
            {#if session.actionStatus?.state==='accepted' && lastSkill?.skill_instance_id &&
                session.actionStatus.key==='use_skill/'+lastSkill.skill_instance_id}
                <small>上次行动</small>
                <strong role="status" data-submit-state="accepted">{knowledgeText(lastSkill)}</strong>
            {:else if session.actionStatus}
                <small>{['sending','checking','unknown','queued'].includes(session.actionStatus.state) ? '行动状态' : '上次行动'}</small>
                <ActionReceipt {session}/>
            {:else if lastSkill}
                <small>上次技能</small>
                <strong>{knowledgeText(lastSkill)}</strong>
            {:else if game}
                <small>场上存活</small>
                <strong>{game.participants.filter(player=>player.alive).length} / {game.participants.length} 席</strong>
            {/if}
        </div>
    {/if}
    {#if notice?.stream==='private'}
        <div class="personal-notice"><JudgeBanner item={notice}/></div>
    {/if}
</div>

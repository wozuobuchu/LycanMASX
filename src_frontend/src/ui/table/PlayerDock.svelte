<script lang="ts">
    import type { Snippet } from 'svelte';
    import type { Session } from '../session.svelte';
    import type { Announcement } from '../judge-playback';
    import type { TableTurn } from '../table-turn.svelte';
    import { knowledgeText } from '../judge-events';
    import { actions, choices, skillName, seatName, seatList } from '../game-labels';
    import JudgeBanner from '../JudgeBanner.svelte';
    import TurnCard from '../TurnCard.svelte';
    import ActionReceipt from '../ActionReceipt.svelte';
    let { hand, turn, session, expired, openChat, notice }: {
        hand:Snippet; turn:TableTurn; session:Session; expired:boolean; openChat:()=>void; notice:Announcement|null;
    }=$props();
    const game = $derived(session.pair?.room.current_game);
    const submitted = $derived(session.pair?.self.current_game?.submitted);
    const lastSkill = $derived(session.pair?.self.current_game?.knowledge?.filter(row=>row.kind==='skill_choice').at(-1));
</script>

{#snippet record()}
        {#if submitted?.length}<details class="submitted" data-submit-state={session.actionStatus?.state==='accepted' && turn.active ? 'accepted' : undefined}><summary>本窗已提交</summary><div>{#each submitted as s}
            <p>{s.skill ? skillName(s.skill) : actions[String(s.action)] ?? s.action}
            {s.target !== undefined ? s.target===null ? '弃权' : seatName(s.target) : Array.isArray(s.targets) ? seatList(s.targets) : ''}
            {typeof s.standing==='boolean' ? s.standing ? '已参选' : '未参选' : ''}
            {typeof s.choice==='string' ? choices[s.choice] ?? s.choice : ''}
            {s.decision_id !== undefined ? '邀请 '+s.decision_id : ''}</p>{/each}</div></details>{/if}
{/snippet}

<div class="player-dock" class:acting={!!turn.active}>
    {@render hand()}
    {#if turn.active}
        <div class="turn-slot">
            <TurnCard {turn} {session} {expired} {openChat}/>
            {#if !turn.collapsed}{@render record()}{/if}
            {#if session.actionStatus?.state==='accepted' && !turn.collapsed && !submitted?.length}
                {@const previous=actions[session.actionStatus.key.split('/')[0]] ?? '操作'}
                <div class="turn-receipt" role="status" data-submit-state="accepted" title={previous}>
                    上次<span> · {previous} </span>已提交
                </div>
            {:else if session.actionStatus?.state!=='accepted'}
                <ActionReceipt {session}/>
            {/if}
        </div>
    {:else if game || session.actionStatus}
        <div class="dock-rest">
            {@render record()}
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

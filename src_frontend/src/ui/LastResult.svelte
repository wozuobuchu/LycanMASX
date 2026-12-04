<script lang="ts">
    import type { Board, Id } from '../protocol/messages';
    import { factions, outcomeNames, roleName, seatName } from './game-labels';
    import InfoCells from './InfoCells.svelte';

    let { result, userId }: { result: Board; userId: Id } = $props();
</script>

{#if result.outcome}
    {@const outcome = result.outcome}
    {@const participated = result.participants.some(p => p.user_id === userId)}
    <details class="table-fold" data-outcome={outcome.reason} open>
        <summary>查看上局结果</summary>
        <div class="fold-body">
            <InfoCells label="结算结果" items={[outcomeNames[outcome.reason] ?? outcome.reason,
                ...(outcome.reason === 'victory' && participated ? [outcome.winning_players?.includes(userId) ? '你获胜了' : '你未获胜'] : [])]}/>
            {#if outcome.winning_factions?.length}
                <InfoCells label="胜利阵营" items={['胜利阵营', ...outcome.winning_factions.map(f => factions[String(f)] ?? String(f))]}/>
            {/if}
            <ol>
                {#each result.participants as player}
                    {@const card = outcome.cards?.find(c => c.user_id === player.user_id)}
                    <li>{seatName(player.seat)} {player.display_name}{card ? ' ' + roleName(card.role) : ''}{outcome.winning_players?.includes(player.user_id) ? ' 胜利' : ''}</li>
                {/each}
            </ol>
        </div>
    </details>
{/if}

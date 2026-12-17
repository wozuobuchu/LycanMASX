<script lang="ts">
    import type { Board, Id } from '../protocol/messages';
    import { factions, outcomeNames, roleName, seatName } from './game-labels';
    import RoleCardArt from './RoleCardArt.svelte';
    import {roles, type RoleId} from '../data/catalog';
    import InfoCells from './InfoCells.svelte';

    let { result, userId }: { result: Board; userId: Id } = $props();
</script>

{#if result.outcome}
    {@const outcome = result.outcome}
    {@const participated = result.participants.some(p => p.user_id === userId)}
    {@const won = outcome.winning_players?.includes(userId)}
    <details class="table-fold" class:won data-outcome={outcome.reason} open>
        <summary>查看上局结果</summary>
        <div class="fold-body">
            <h2>{outcome.reason === 'victory' && participated ? won ? '胜利' : '落败' : outcome.reason === 'round_limit_draw' ? '平局' : '终局回顾'}</h2>
            <InfoCells label="结算结果" items={[outcomeNames[outcome.reason] ?? outcome.reason,
                ...(outcome.reason === 'victory' && participated ? [outcome.winning_players?.includes(userId) ? '你获胜了' : '你未获胜'] : [])]}/>
            {#if outcome.winning_factions?.length}
                <InfoCells label="胜利阵营" items={['胜利阵营', ...outcome.winning_factions.map(f => factions[String(f)] ?? String(f))]}/>
            {/if}
            <ol>
                {#each result.participants as player}
                    {@const card = outcome.cards?.find(c => c.user_id === player.user_id)}
                    <li class:winner={outcome.winning_players?.includes(player.user_id)}>
                        {#if card && Object.hasOwn(roles,card.role)}<RoleCardArt role={card.role as RoleId} emblemFallback/>{/if}
                        <span>{seatName(player.seat)} {player.display_name}{card ? ' ' + roleName(card.role) : ''}{outcome.winning_players?.includes(player.user_id) ? ' 胜利' : ''}</span></li>
                {/each}
            </ol>
        </div>
    </details>
{/if}

<style>
    .table-fold {--tint:var(--pink); background:linear-gradient(120deg,#251927,#0a1723);}
    .table-fold.won {--tint:#ffe4a2; background:linear-gradient(120deg,#322a24,#0a1723);}
    h2 {margin:6px 0 12px; color:var(--tint); font-weight:850; letter-spacing:.16em; text-shadow:0 0 22px color-mix(in srgb,var(--tint) 40%,transparent);}
    .fold-body ol {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,92px),1fr)); list-style:none; gap:8px; padding:8px 0 0;}
    li {display:grid; gap:6px; align-content:start; justify-items:center; font-size:13px; text-align:center;}
    li :global(.role-art) {max-width:106px;}
    .winner {color:#ffe8a8;}
</style>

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
    <details class="table-fold result-sheet" class:won data-outcome={outcome.reason} open>
        <summary>查看上局结果</summary>
        <button class="result-close" aria-label="关闭上局结果" onclick={(event)=>{
            const sheet=event.currentTarget.closest('details')!;
            sheet.open=false;
            sheet.querySelector('summary')?.focus({preventScroll:true});
        }}>×</button>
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
    .result-sheet {
        --tint:var(--pink); position:fixed; top:8px; inset-inline:0; margin:auto; width:max-content;
        max-width:calc(100% - 24px); z-index:10; background:var(--sheet); box-shadow:0 10px 45px #04132859;
    }
    .result-sheet[open] {top:min(12dvh,92px); width:min(780px,95%); padding:6px 10px; border-top-color:var(--accent);}
    .result-sheet[open] summary {margin-right:46px;}
    .result-sheet .result-close {position:absolute; right:6px; top:6px; width:44px; font-size:23px;}
    .result-sheet .fold-body {max-height:calc(83dvh - 66px); overflow:auto; overscroll-behavior:contain;}
    .result-sheet.won {--tint:var(--accent);}
    .result-sheet:not([open]) {top:4px; right:var(--gutter); left:auto;}
    @media(max-width:520px) {
        /* Use the result banner's reserved strip, never cover a playable seat or a navigation link. */
        .result-sheet:not([open]) {position:absolute; inset:2px 0 auto;}
    }
    h2 {margin:6px 0 12px; color:var(--tint); font-weight:850; letter-spacing:.16em; text-shadow:0 0 22px color-mix(in srgb,var(--tint) 40%,transparent);}
    .fold-body ol {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,92px),1fr)); list-style:none; gap:8px; padding:8px 0 0;}
    li {display:grid; gap:6px; align-content:start; justify-items:center; font-size:13px; text-align:center;}
    li :global(.role-art) {max-width:106px;}
    .winner {color:#d5fffb;}
</style>

<script lang="ts">
    import { defaultText as base } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { roles as roleSample } from '../data/catalog.ts';
    import { t } from '../i18n/ui.ts';
    import type { Board, Id } from '../protocol/messages';
    import { factions, outcomeNames, roleName, seatName } from './game-labels';
    import RoleCardArt from './RoleCardArt.svelte';
    import {roles, type RoleId} from './catalog.ts';
    import InfoCells from './InfoCells.svelte';

    let { result, userId }: { result: Board; userId: Id } = $props();
</script>

{#if result.outcome}
    {const outcome = $derived(result.outcome)}
    {const participated = $derived(result.participants.some(p => p.user_id === userId))}
    {const won = $derived(outcome.winning_players?.includes(userId))}
    <div class="result-slot">
        <details class={['table-fold result-sheet', { won }]} data-outcome={outcome.reason} open>
            <summary><span class="recall"><Caption id="viewLastResult"/></span><span class="caption"><Caption id="lastResult"/></span><span class="fold"><Caption id="hide"/></span></summary>
            <div class="fold-body">
                <div class="verdict">
                    <h2><Caption id={outcome.reason === 'victory' && participated ? won ? 'won' : 'lost' : outcome.reason === 'round_limit_draw' ? 'draw' : 'recap'}/></h2>
                    <InfoCells label={t('result')} samples={[base('victory'),base('youWon')]} items={[outcomeNames[outcome.reason] ?? outcome.reason,
                        ...(outcome.reason === 'victory' && participated ? [outcome.winning_players?.includes(userId) ? t('youWon') : t('youLost')] : [])]}/>
                    {#if outcome.winning_factions?.length}
                        <InfoCells label={t('winners')} samples={[base('winners'), ...outcome.winning_factions.map(()=>base('wolves'))]} items={[t('winners'), ...outcome.winning_factions.map(f => factions[String(f)] ?? String(f))]}/>
                    {/if}
                </div>
                <ol>
                    {#each result.participants as player}
                        {const card = $derived(outcome.cards?.find(c => c.user_id === player.user_id))}
                        <li class={{ winner: outcome.winning_players?.includes(player.user_id) }}>
                            {#if card && Object.hasOwn(roles,card.role)}<RoleCardArt role={card.role as RoleId} emblemFallback/>{/if}
                            <strong><Caption value={seatName(player.seat)} sample={base('seatNumber',{seat:player.seat})}/> {player.display_name}</strong>
                            <div class="role-line">{#if card}<Caption value={roleName(card.role)} sample={roleSample[card.role as RoleId]?.name ?? card.role}/>{/if}
                                {#if outcome.winning_players?.includes(player.user_id)}<span><Caption id="won"/></span>{/if}
                            </div>
                        </li>
                    {/each}
                </ol>
            </div>
        </details>
    </div>
{/if}

<style>
    .result-slot {width:112px;flex:none;height:44px;}
    .result-sheet {--tint:var(--pink);border:none;background:var(--veil),var(--control);}
    .result-sheet summary {color:var(--ink); font-size:13px; padding:5px 7px; gap:4px;}
    .result-sheet:not([open]) :is(.fold,.caption),.result-sheet[open] .recall {display:none;}
    .result-sheet:not([open]) summary::after {margin-inline:0; width:6px;height:6px;}
    .result-sheet[open] {
        position:fixed; inset:min(12dvh,92px) 0 auto; margin:auto; width:min(780px,95%);
        padding:6px 10px; z-index:10; background:var(--sheet); border-top:2px solid var(--accent);
        box-shadow:var(--shadow); backdrop-filter:blur(14px);
    }
    .result-sheet[open] summary {width:fit-content; margin-left:auto; gap:10px; color:var(--accent);}
    .result-sheet[open] .caption {
        position:absolute; left:18px; top:28px; transform:translateY(-50%); pointer-events:none;
        letter-spacing:.13em; padding-left:10px;
        border-left:3px solid var(--tint); color:var(--ink); font-size:17px;
    }
    .result-sheet[open] summary::after {margin:0 8px 0 0;}
    .result-sheet[open] summary:hover {background:var(--item-selected);}
    .result-sheet .fold-body {border:0; max-height:calc(83dvh - 66px); overflow:auto; overscroll-behavior:contain;}
    .result-sheet.won {--tint:var(--accent);}
    .verdict {display:flex;gap:8px;align-items:center;flex-wrap:wrap;}
    h2 {margin:4px 16px 4px 0; color:var(--tint); font-weight:850; letter-spacing:.16em; text-shadow:0 0 22px color-mix(in srgb,var(--tint) 40%,transparent);}
    .fold-body ol {display:grid; grid-template-columns:repeat(auto-fit,minmax(min(100%,92px),1fr)); list-style:none; gap:8px; padding:8px 0 0;}
    li {display:grid; min-width:0;grid-template-columns:100%; gap:4px; align-content:start; justify-items:center; font-size:13px; text-align:center;}
    li :global(.role-art) {max-width:106px;}
    li strong {margin-top:3px;overflow-wrap:anywhere;max-width:100%;}
    .role-line {display:flex;align-items:center;justify-content:center;flex-wrap:wrap;gap:3px 6px;font-size:12px;color:var(--muted);}
    .winner span {padding:1px 6px;white-space:nowrap;background:var(--silver);color:var(--on-silver);}
    @media(max-width:420px) {
        .result-sheet .fold-body {padding:10px 5px;}
        .fold-body ol {grid-template-columns:repeat(3,minmax(0,1fr));}
    }
</style>

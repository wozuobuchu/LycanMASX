<script lang="ts">
    import Caption from '../components/Caption.svelte';
    import { t } from '../../i18n/ui.ts';
    import type { Snippet } from 'svelte';
    import type { HumanSession } from '../session.svelte';
    import type { Announcement } from '../judge-playback';
    import type { TableTurn } from '../table-turn.svelte';
    import { actionKey } from '../../protocol/actions';
    import { submissionText, turnResult } from '../judge-events';
    import { phaseNamesKeys } from '../game-labels';
    import JudgeBanner from '../JudgeBanner.svelte';
    import TurnCard from '../TurnCard.svelte';
    import ActionReceipt from '../ActionReceipt.svelte';
    let { hand, turn, session, expired, openChat, notice }: {
        hand:Snippet; turn:TableTurn; session:HumanSession; expired:boolean; openChat:()=>void; notice:Announcement|null;
    }=$props();
    const pair=$derived(session.game.pair);
    const game=$derived(pair?.room.current_game);
    const submitted=$derived(pair?.self.current_game?.submitted ?? []);
    const status=$derived(session.game.actionStatus);
    // A reply can arrive after the command advanced the game to the next window.
    const acceptedKey=$derived(pair && status?.state==='accepted' && session.game.queue?.acceptedInWindow(pair,status.key) ? status.key : undefined);
    const result=$derived(game && turnResult(game.phase,submitted,acceptedKey));
    const feedback=$derived(session.turnFeedback);
    const verify=$derived(status?.state==='unknown' && session.game.queue?.hasPending);
    const canReview=$derived(submitted.length>0 && !verify);
    const taskKey=$derived(turn.active && actionKey(turn.active));
    // Track both changes even when a previous failure remains visible. Unrelated
    // snapshots replace action objects without changing the active task key.
    $effect(()=>{
        const task=taskKey, receipt=feedback;
        if (!canReview || task || receipt) turn.showingRecord=false;
    });
    function toggleRecord(event:MouseEvent) {
        // A receipt can arrive before the native details toggle event is dispatched.
        event.preventDefault();
        turn.showingRecord=!turn.showingRecord;
    }
</script>

<div class="player-dock">
    {@render hand()}
    {#if game}
        <div class="turn-slot" data-submit-state={status?.state==='accepted' ? 'accepted' : undefined}>
            {#if turn.active && !verify}
                <TurnCard {turn} {session} {expired} {openChat}/>
            {:else}
                <section class={['turn-rest', { 'turn-result': !!result && !feedback }]} role="status" aria-atomic="true">
                    {#if feedback}
                        <span class="turn-caption"><Caption id="status"/></span>
                        <ActionReceipt session={session.game}/>
                    {:else if result}
                        <span class="turn-caption"><Caption id="sent"/></span>
                        <strong class="turn-title"><Caption fixed value={result.title}/></strong>
                        <p>{result.hint}</p>
                    {:else}
                        <span class="turn-caption"><Caption widest id={phaseNamesKeys[game.phase as keyof typeof phaseNamesKeys]}/></span>
                        <strong class="turn-title"><Caption fixed value={t('aliveCount', {alive:game.participants.filter(player=>player.alive).length, total:game.participants.length})}/></strong>
                    {/if}
                </section>
            {/if}
            {#if canReview}
                <details class="submitted" open={turn.showingRecord}>
                    <summary onclick={toggleRecord}>{turn.showingRecord ? t('returnToTurn') : t('sentThisTurn')}</summary>
                    {#if turn.showingRecord}<strong>{t('sentThisTurn')}</strong>{/if}
                    <div>{#each submitted as row}<p>{submissionText(row)}</p>{/each}</div>
                </details>
            {/if}
        </div>
    {:else if feedback}
        <div class="dock-rest"><ActionReceipt session={session.game}/></div>
    {/if}
    {#if notice?.stream==='private'}
        <div class="personal-notice"><JudgeBanner item={notice}/></div>
    {/if}
</div>

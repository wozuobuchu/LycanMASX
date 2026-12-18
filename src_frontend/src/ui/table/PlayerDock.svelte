<script lang="ts">
    import type { Snippet } from 'svelte';
    import type { Session } from '../session.svelte';
    import type { Announcement } from '../judge-playback';
    import type { TableTurn } from '../table-turn.svelte';
    import JudgeBanner from '../JudgeBanner.svelte';
    import TurnCard from '../TurnCard.svelte';
    import ActionReceipt from '../ActionReceipt.svelte';
    let { hand, turn, session, expired, openChat, notice }: {
        hand:Snippet; turn:TableTurn; session:Session; expired:boolean; openChat:()=>void; notice:Announcement|null;
    }=$props();
</script>

<div class="player-dock" class:acting={!!turn.active}>
    {@render hand()}
    {#if turn.active}
        <div class="turn-slot"><TurnCard {turn} {session} {expired} {openChat}/></div>
    {:else if session.pair?.room.current_game}
        <div class="dock-rest"><i aria-hidden="true"></i>等待下一次行动</div>
    {/if}
    <ActionReceipt {session}/>
    {#if notice?.stream==='private'}
        <div class="personal-notice"><JudgeBanner item={notice}/></div>
    {/if}
</div>

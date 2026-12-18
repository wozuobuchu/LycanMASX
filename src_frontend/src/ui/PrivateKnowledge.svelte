<script lang="ts">
    import type { Hand } from '../protocol/messages';
    import { seatList, seatName, roleName } from './game-labels';
    import { knowledgeText } from './judge-events';

    let { hand }: { hand: Hand } = $props();
    const knownWolves = $derived(Array.isArray(hand.known_wolves) ? hand.known_wolves : []);
    let records: HTMLDetailsElement;
    function dismiss(event: KeyboardEvent) {
        if (event.key !== 'Escape' || event.defaultPrevented || !records.open ||
            !(event.target instanceof Node) || !records.contains(event.target)) return;
        // Dismiss the inner layer first, leaving the mobile hand dialog in place.
        event.preventDefault();
        records.open = false;
        records.querySelector('summary')?.focus({preventScroll: true});
    }
</script>

<svelte:window onkeydown={dismiss}/>
<details class="table-fold" bind:this={records}>
    <summary>私有知识 <span class="record-count">{hand.knowledge?.length ?? 0} 条记录{#if knownWolves.length} · 已知狼人 {knownWolves.length} 席{/if}</span></summary>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The independently scrolling history needs keyboard access.) -->
    <section class="fold-body" tabindex="0" aria-label="个人记录">
        <b class="private-label">私有知识　·　仅你可见</b>
        {#if knownWolves.length}<p>已知狼人　{seatList(knownWolves)}</p>{/if}
        {#if Array.isArray(hand.mutual_wolves) && hand.mutual_wolves.length}<p>互认狼人　{seatList(hand.mutual_wolves)}</p>{/if}
        {#if typeof hand.idol === 'number'}<p>崇拜目标　{seatName(hand.idol)}</p>{/if}
        {#if typeof hand.observed_role === 'string'}<p>查验所见身份　{roleName(hand.observed_role)}</p>{/if}
        {#if typeof hand.copy_source === 'number'}<p>模仿来源　{seatName(hand.copy_source)}</p>{/if}
        {#if 'team_attack_target' in hand}<p>团队刀口　{seatName(hand.team_attack_target)}</p>{/if}
        {#if Array.isArray(hand.rescue_targets)}<p>可救目标　{seatList(hand.rescue_targets)}</p>{/if}
        {#if Array.isArray(hand.wolf_attack_votes)}
            {#each hand.wolf_attack_votes as vote}<p>队友狼刀　{seatName(vote.seat)} → {seatName(vote.target)}</p>{/each}
        {/if}
        {#if hand.knowledge?.length}
            <ol>{#each hand.knowledge as record}<li>{knowledgeText(record)}</li>{/each}</ol>
        {:else}<small>暂无私有记录</small>{/if}
    </section>
</details>

<script lang="ts">
    import type { Snippet } from 'svelte';
    import type { Announcement } from '../judge-playback';
    import JudgeBanner from '../JudgeBanner.svelte';
    import DealFlight from './DealFlight.svelte';
    import BallotLinks from './BallotLinks.svelte';

    let { count, dealing, seated, bulletin, announcement, mirror, seat, observers }: {
        bulletin:Announcement|null; count:number; dealing:boolean; seated:number; announcement:Announcement|null; mirror:Snippet;
        seat:Snippet<[number]>; observers:Snippet;
    } = $props();
    const split = $derived(Math.ceil(count / 2));
</script>

<section class={['members', { crowded: count>8 }]} aria-label="房间成员">
    <JudgeBanner item={bulletin}/>
    <div class="assembly">
        <h2><span>房间成员</span> <small>{seated} / {count} 席</small></h2>
        <div class="assembly-tools">{@render observers()}</div>
    </div>
    <div class="dais">{@render mirror()}</div>
    <div class="roster-list">
        <div class="live-board">
            {#each [0,1] as side}
                <div class={['wing', { east: side===1 }]}>
                    {#each Array(side ? count-split : split) as _,i}
                        {const n = $derived(side*split+i)}
                        <div class="seat-wrap" data-place={n}>{@render seat(n)}</div>
                    {/each}
                </div>
            {/each}
            {#if announcement?.stream==='public' && announcement.votes?.length}
                {#key announcement}<BallotLinks votes={announcement.votes}/>{/key}
            {/if}
        </div>
    </div>
    {#if dealing}<DealFlight/>{/if}
</section>

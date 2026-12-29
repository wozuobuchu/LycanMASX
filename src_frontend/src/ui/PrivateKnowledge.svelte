<script lang="ts">
    import { languages, translator } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import { t } from '../i18n/ui.ts';
    import type { Hand } from '../protocol/messages';
    import { seatList, seatName, roleName } from './game-labels';
    import { knowledgeText } from './judge-events';

    let { hand }: { hand: Hand } = $props();
    const knownWolves = $derived(Array.isArray(hand.known_wolves) ? hand.known_wolves : []);
    const count = $derived(hand.knowledge?.length ?? 0);
</script>

<details class="table-fold" data-escape-close>
    <summary><Caption id="privateIntel"/> <span class="record-count">
        <Caption value={t('records',{count})} sample={languages.map(lang=>translator(lang)('records',{count}))}/>
        {#if knownWolves.length}
            <Caption value={t('knownWolves',{seats:knownWolves.length})} sample={languages.map(lang=>translator(lang)('knownWolves',{seats:knownWolves.length}))}/>
        {/if}
    </span></summary>
    <!-- svelte-ignore a11y_no_noninteractive_tabindex (The independently scrolling history needs keyboard access.) -->
    <section class="fold-body" tabindex="0" aria-label={t('myLog')}>
        <b class="private-label">{t('privateOnlyYou')}</b>
        {#if knownWolves.length}<p>{t('knownPack', {seats:seatList(knownWolves)})}</p>{/if}
        {#if Array.isArray(hand.mutual_wolves) && hand.mutual_wolves.length}<p>{t('packAllies', {seats:seatList(hand.mutual_wolves)})}</p>{/if}
        {#if typeof hand.idol === 'number'}<p>{t('idol', {seat:seatName(hand.idol)})}</p>{/if}
        {#if typeof hand.observed_role === 'string'}<p>{t('apparentRole', {role:roleName(hand.observed_role)})}</p>{/if}
        {#if typeof hand.copy_source === 'number'}<p>{t('copiedFrom', {seat:seatName(hand.copy_source)})}</p>{/if}
        {#if 'team_attack_target' in hand}<p>{t('packTarget', {seats:seatName(hand.team_attack_target)})}</p>{/if}
        {#if Array.isArray(hand.rescue_targets)}<p>{t('canSave', {seats:seatList(hand.rescue_targets)})}</p>{/if}
        {#if Array.isArray(hand.wolf_attack_votes)}
            {#each hand.wolf_attack_votes as vote}<p>{t('allyVote', {voter:seatName(vote.seat), target:seatName(vote.target)})}</p>{/each}
        {/if}
        {#if hand.knowledge?.length}
            <ol>{#each hand.knowledge as record}<li>{knowledgeText(record)}</li>{/each}</ol>
        {:else}<small><Caption id="noPrivateRecords"/></small>{/if}
    </section>
</details>

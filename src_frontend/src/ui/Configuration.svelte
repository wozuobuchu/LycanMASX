<script lang="ts">
    import { onMount } from 'svelte';
    import { GameError, readTemplateCatalog, type Configuration, type Pair, type TemplateCatalog } from '../protocol/messages';
    import type { Session } from './session.svelte';
    import { presetName, roleName, ruleNames, ruleValueName } from './game-labels';
    import { badgeExplosion } from '../data/sheriff-badge';
    let {session, pair}: {session:Session; pair:Pair} = $props();
    let catalog = $state<TemplateCatalog>({roles:[], presets:[]});
    let selection = $state(''), edited = $state<Configuration>({deck:{},rules:{}});
    let version = 0;
    let loading = $state(false);
    let invalidField = $state('');
    let countsOpen = $state(false);
    const MIN_PLAYERS = 4, MAX_PLAYERS = 16;
    const playerCount = $derived(Object.values(edited.deck).reduce((total, count) => total + count, 0));
    const permissions = $derived(pair.self.actions.some(a => a.action === 'set_template'));
    const choices: Record<string,string[]> = {victory:['eliminate_group','eliminate_faction'],sheriff_badge_explosion:Object.keys(badgeExplosion.modes),witch_self_save:['forbidden','first_night_only','allowed'],guard_and_save:['die','survive']};
    let applied = $derived(JSON.stringify(pair.room.configuration));
    let appliedPreset = $derived(pair.room.preset_key ?? '');
    $effect(() => { edited = JSON.parse(applied); selection = appliedPreset; loading = false; ++version; });
    onMount(() => { void loadCatalog(); });
    async function loadCatalog() {
        const reply = await session.command('template_catalog');
        const available = readTemplateCatalog(reply?.catalog);
        if (available) catalog = available;
    }
    async function loadPreset(key: string) {
        selection = key;
        const seq = ++version;
        invalidField = '';
        loading = true;
        const r = await session.command('get_template', key ? {preset:key} : {}, 'get_template/' + key);
        if (seq === version) {
            loading = false;
            if (r?.configuration) edited = structuredClone(r.configuration as Configuration);
            else { edited = JSON.parse(applied); selection = appliedPreset; }
        }
    }
    async function apply() {
        invalidField = '';
        const deck = Object.fromEntries(Object.entries(edited.deck).filter(([,count]) => count !== 0 && count != null));
        await session.perform('set_template', async (client, progress) => {
            try { return await session.roomWrite(client,'game_request', {data:{action:'set_template',deck,rules:{...edited.rules}}}, progress); }
            catch (error) {
                if (error instanceof GameError && typeof error.detail.field === 'string') {
                    invalidField = error.detail.field;
                    if (invalidField.startsWith('deck')) countsOpen = true;
                }
                throw error;
            }
        });
    }
</script>
<section class="game-box">
        <fieldset disabled={!permissions} class="game-form">
            <label>板型<select aria-label="板型" value={selection} onchange={e => loadPreset(e.currentTarget.value)}>
                <option value="">当前配置</option>{#each catalog.presets as key}<option value={key}>{presetName(key)}</option>{/each}</select></label>
            {#if session.sending['get_template/'+selection]}<span class="sending" role="status">读取板型</span>{/if}
            {#if !catalog.presets.length}<button type="button" onclick={loadCatalog}>重新读取板型</button>{/if}
            <fieldset disabled={loading} class="rule-grid">{#each Object.entries(ruleNames) as [key,label]}
                {#if choices[key]}<label>{label}<select disabled={key === 'sheriff_badge_explosion' && !edited.rules.sheriff} aria-invalid={invalidField === 'rules.'+key} bind:value={edited.rules[key]}>{#each choices[key] as v}<option value={v}>{ruleValueName(v)}</option>{/each}</select></label>
                {:else}<label class="check"><input type="checkbox" aria-invalid={invalidField === 'rules.'+key} checked={edited.rules[key] === true} onchange={e => edited.rules[key] = e.currentTarget.checked} />{label}</label>{/if}
            {/each}</fieldset>
            <details bind:open={countsOpen}><summary>编辑角色张数</summary><div class="role-counts">{#each catalog.roles as key}
                <label>{roleName(key)}<input type="number" min="0" max={MAX_PLAYERS} aria-invalid={invalidField === 'deck.'+key} value={edited.deck[key] ?? 0} oninput={e => edited.deck[key] = e.currentTarget.valueAsNumber || 0} /></label>
            {/each}</div></details>
            {#if permissions}
                <small>已配 {playerCount} 张，开局需 {MIN_PLAYERS}–{MAX_PLAYERS} 张</small>
                <button class="accent-button" aria-busy={!!session.sending.set_template} disabled={!catalog.presets.length || loading || playerCount < MIN_PLAYERS || playerCount > MAX_PLAYERS} onclick={apply}>应用配牌与房规</button>
            {/if}
        </fieldset>
</section>

<style>
    .game-form { margin-top:12px; gap:14px; }
    .rule-grid {border:0; margin:0; padding:12px 0; min-width:0; border-block:1px solid var(--line);}
    .rule-grid label {align-content:end; min-width:0;}
    .rule-grid label.check {min-height:44px; cursor:pointer; background:var(--soft); padding:7px;}
    .role-counts {margin-block:10px;}
    .role-counts label {grid-template-columns:1fr 63px; align-items:center; padding-left:8px; background:#162938;}
    .game-form summary {display:flex; align-items:center; justify-content:space-between; min-height:44px;}
    .game-form summary::after {content:'＋';font-size:20px; color:var(--accent);}
    details[open] summary::after {content:'−';}
    .game-form .accent-button {min-height:44px;}
</style>

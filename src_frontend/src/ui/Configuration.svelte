<script lang="ts">
    import { onMount } from 'svelte';
    import { GameError, type Configuration, type Pair } from '../protocol/messages';
    import type { Session } from './session.svelte';
    import { roles } from '../data/roles';
    let {session, pair}: {session:Session; pair:Pair} = $props();
    type Item = {key:string; name:string};
    let presets = $state<Item[]>([]), available = $state<Item[]>([]);
    let selection = $state(''), edited = $state<Configuration>({deck:{},rules:{}});
    let version = 0;
    let loading = $state(false);
    let invalidField = $state('');
    let countsOpen = $state(false);
    const MIN_PLAYERS = 4, MAX_PLAYERS = 16;
    const playerCount = $derived(Object.values(edited.deck).reduce((total, count) => total + count, 0));
    const permissions = $derived(pair.self.actions.some(a => a.action === 'set_template'));
    const rules: Record<string,string> = {victory:'胜利条件',sheriff:'警长',reveal_eliminated_roles:'出局亮牌',public_ballots:'公开票型',
        first_night_attacks:'首夜狼刀',first_night_charm:'首夜魅惑',witch_self_save:'女巫自救',guard_and_save:'同守同救'};
    const values: Record<string,string> = {eliminate_group:'屠边',eliminate_faction:'屠城',forbidden:'禁止',first_night_only:'仅首夜',allowed:'允许',die:'出局',survive:'存活'};
    const choices: Record<string,string[]> = {victory:['eliminate_group','eliminate_faction'],witch_self_save:['forbidden','first_night_only','allowed'],guard_and_save:['die','survive']};
    const roleName = (key:string) => roles[key as keyof typeof roles]?.name ?? key;
    let applied = $derived(JSON.stringify(pair.room.configuration));
    let appliedPreset = $derived(pair.room.preset_key ?? '');
    $effect(() => { edited = JSON.parse(applied); selection = appliedPreset; loading = false; ++version; });
    onMount(() => { void catalog(); });
    async function catalog() {
        const r = await session.command('template_catalog');
        if (r?.catalog) {const c = r.catalog as {roles:Item[];presets:Item[]}; available = c.roles; presets = c.presets;}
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

        <p>{Object.entries(pair.room.configuration.deck).map(([key,n]) => roleName(key) + ' ×' + n).join('、')}</p>
        <fieldset disabled={!permissions} class="game-form">
            <label>板型<select aria-label="板型" value={selection} onchange={e => loadPreset(e.currentTarget.value)}>
                <option value="">当前配置</option>{#each presets as p}<option value={p.key}>{p.name}</option>{/each}</select></label>
            {#if session.sending['get_template/'+selection]}<span class="sending" role="status">读取板型</span>{/if}
            {#if !presets.length}<button type="button" onclick={catalog}>重新读取板型</button>{/if}
            <fieldset disabled={loading} class="rule-grid">{#each Object.keys(rules) as key}
                {#if choices[key]}<label>{rules[key]}<select aria-invalid={invalidField === 'rules.'+key} bind:value={edited.rules[key]}>{#each choices[key] as v}<option value={v}>{values[v]}</option>{/each}</select></label>
                {:else}<label class="check"><input type="checkbox" aria-invalid={invalidField === 'rules.'+key} checked={edited.rules[key] === true} onchange={e => edited.rules[key] = e.currentTarget.checked} />{rules[key]}</label>{/if}
            {/each}</fieldset>
            <details bind:open={countsOpen}><summary>编辑角色张数</summary><div class="role-counts">{#each available as role}
                <label>{role.name}<input type="number" min="0" max={MAX_PLAYERS} aria-invalid={invalidField === 'deck.'+role.key} value={edited.deck[role.key] ?? 0} oninput={e => edited.deck[role.key] = e.currentTarget.valueAsNumber || 0} /></label>
            {/each}</div></details>
            {#if permissions}
                <small>已配 {playerCount} 张，开局需 {MIN_PLAYERS}–{MAX_PLAYERS} 张</small>
                <button aria-busy={!!session.sending.set_template} disabled={!presets.length || loading || playerCount < MIN_PLAYERS || playerCount > MAX_PLAYERS} onclick={apply}>应用配牌与房规</button>
            {/if}
        </fieldset>
</section>

<script lang="ts">
    import Caption from './components/Caption.svelte';
    import { defaultText as base } from '../i18n/index.ts';
    import { t } from '../i18n/ui.ts';
    import { onMount, tick } from 'svelte';
    import { GameError, readTemplateCatalog, type Configuration, type Pair, type TemplateCatalog } from '../protocol/messages';
    import type { GameSession } from '../session/game-session.svelte';
    import { presetName, roleName, ruleNames, ruleValueName } from './game-labels';
    import { badgeExplosion, roleIndex, templateIndex, orderedDeck } from './catalog.ts';
    let {session, pair}: {session:GameSession; pair:Pair} = $props();
    let catalog = $state<TemplateCatalog>({roles:[], presets:[]});
    let selection = $state(''), edited = $state<Configuration>({deck:{},rules:{}});
    let version = 0;
    let loading = $state(false);
    let readingCatalog = $state(true);
    let invalidField = $state('');
    let validationIssue:GameError | undefined;
    let countsOpen = $state(false);
    let editor: HTMLDivElement;
    const groups = [
        {get title() { return t('victoryDisclosure'); }, keys:['victory','reveal_eliminated_roles','public_ballots']},
        {get title() { return t('sheriffBadge'); }, keys:['sheriff','sheriff_badge_explosion']},
        {get title() { return t('nightRules'); }, keys:['first_night_attacks','first_night_charm','witch_self_save','guard_and_save']},
    ];
    const MIN_PLAYERS = 4, MAX_PLAYERS = 16;
    const playerCount = $derived(Object.values(edited.deck).reduce((total, count) => total + count, 0));
    const permissions = $derived(pair.self.actions.some(a => a.action === 'set_template'));
    const pending = new Map<string,ReturnType<GameSession['command']>>();
    const choices: Record<string,string[]> = {victory:['eliminate_group','eliminate_faction'],sheriff_badge_explosion:Object.keys(badgeExplosion.modes),witch_self_save:['forbidden','first_night_only','allowed'],guard_and_save:['die','survive']};
    let applied = $derived(JSON.stringify(pair.room.configuration));
    let appliedPreset = $derived(pair.room.preset_key ?? '');
    $effect(() => { edited = JSON.parse(applied); selection = appliedPreset; loading = false; invalidField = ''; ++version; });
    onMount(() => { void loadCatalog(); });
    async function loadCatalog() {
        readingCatalog = true;
        const reply = await session.command('template_catalog');
        readingCatalog = false;
        const available = readTemplateCatalog(reply?.catalog);
        if (available) catalog = {
            roles:available.roles.sort(roleIndex.compare),
            presets:available.presets.sort(templateIndex.compare),
        };
    }
    async function loadPreset(key: string) {
        selection = key;
        const seq = ++version;
        invalidField = '';
        loading = true;
        // A → B → A can revisit an in-flight key. GameSession ignores duplicate jobs, so reuse A's reply.
        let request = pending.get(key);
        if (!request) {
            request = session.command('get_template', key ? {preset:key} : {}, 'get_template/' + key);
            pending.set(key, request);
        }
        const r = await request;
        pending.delete(key);
        if (seq === version) {
            loading = false;
            if (r?.configuration) edited = structuredClone(r.configuration as Configuration);
            else { edited = JSON.parse(applied); selection = appliedPreset; }
        }
    }
    function clearValidation(event: Event) {
        const field = event.target;
        if (!invalidField || !(field instanceof HTMLInputElement || field instanceof HTMLSelectElement)) return;
        if (field.name !== invalidField && !field.name.startsWith(invalidField + '.')) return;
        invalidField = '';
        if (session.issue === validationIssue) session.issue = undefined;
    }
    async function apply() {
        invalidField = '';
        const deck = Object.fromEntries(orderedDeck(edited.deck).filter(([,count]) => count !== 0 && count != null));
        await session.perform('set_template', async (client, progress) => {
            try { return await session.roomWrite(client,'game_request', {data:{action:'set_template',deck,rules:{...edited.rules}}}, progress); }
            catch (error) {
                if (error instanceof GameError && typeof error.detail.field === 'string') {
                    invalidField = error.detail.field;
                    validationIssue = error;
                    if (invalidField.startsWith('deck')) countsOpen = true;
                    await tick();
                    const field = editor?.querySelector<HTMLElement>(invalidField === 'deck' ? 'details summary' : '[aria-invalid=true]');
                    field?.focus({preventScroll:true});
                    field?.scrollIntoView({block:'center'});
                }
                throw error;
            }
        });
    }
</script>

<div class="configuration">
    <div class="editor" bind:this={editor}>
        <fieldset class="game-form" disabled={!permissions} oninput={clearValidation}>
            <label class="preset"><Caption fixed id="deckPreset"/><select aria-label={t('deckPreset')} aria-busy={readingCatalog} disabled={readingCatalog} value={readingCatalog ? '' : selection} onchange={e => loadPreset(e.currentTarget.value)}>
                    {#if readingCatalog && !catalog.presets.length}
                        <option value="">{selection ? presetName(selection) : t('loadingPreset')}</option>
                    {:else}<option value="">{t('currentRules')}</option>{/if}
                    {#each catalog.presets as key}<option value={key}>{presetName(key)}</option>{/each}
                </select>
            </label>
            {#if session.sending['get_template/'+selection]}<span class="sending" role="status">{t('loadPreset')}</span>{/if}
            {#if !readingCatalog && !catalog.presets.length}<button type="button" onclick={loadCatalog}>{t('reloadPreset')}</button>{/if}
            <fieldset disabled={loading} class="rule-grid">
                {#each groups as group,i}
                    <section class="group">
                        <h3><span aria-hidden="true">0{i+1}</span>{group.title}</h3>
                        {#each group.keys as key}
                            <label class="rule">
                                <Caption fixed wrap value={ruleNames[key]}/>
                                {#if choices[key]}
                                    <select name={'rules.'+key} disabled={key === 'sheriff_badge_explosion' && !edited.rules.sheriff}
                                        aria-invalid={invalidField === 'rules.'+key} bind:value={edited.rules[key]}>
                                        {#each choices[key] as v}<option value={v}>{ruleValueName(v)}</option>{/each}
                                    </select>
                                {:else}
                                    <input type="checkbox" name={'rules.'+key} aria-invalid={invalidField === 'rules.'+key}
                                        checked={edited.rules[key] === true} onchange={e => edited.rules[key] = e.currentTarget.checked} />
                                {/if}
                            </label>
                        {/each}
                    </section>
                {/each}
            </fieldset>
            <details bind:open={countsOpen} ontoggle={e=>{
                if (e.currentTarget.open && !invalidField) e.currentTarget.querySelector('summary')?.scrollIntoView({block:'start'});
            }}>
                <summary aria-describedby={invalidField === 'deck' ? 'settings-notice' : undefined}>{t('roleCounts')}</summary>
                <div class="role-counts">
                    {#each catalog.roles as key}
                        <label class={{ included: edited.deck[key] > 0 }}><Caption fixed wrap value={roleName(key)}/><input type="number" name={'deck.'+key} min="0" max={MAX_PLAYERS}
                            disabled={loading} aria-invalid={invalidField === 'deck.'+key} value={edited.deck[key] ?? 0}
                            oninput={e => edited.deck[key] = e.currentTarget.valueAsNumber || 0} /></label>
                    {/each}
                </div>
            </details>
        </fieldset>
    </div>
    {#if permissions}
        <footer>
            <small class={{ invalid: playerCount < MIN_PLAYERS || playerCount > MAX_PLAYERS }}><Caption wrap value={t('cardsNeed',{count:playerCount,min:MIN_PLAYERS,max:MAX_PLAYERS})} sample={base('cardsNeed',{count:playerCount,min:MIN_PLAYERS,max:MAX_PLAYERS})}/></small>
            <button class="cut primary" aria-busy={!!session.sending.set_template}
                disabled={!catalog.presets.length || loading || !!session.sending.set_template || playerCount < MIN_PLAYERS || playerCount > MAX_PLAYERS}
                onclick={apply}><Caption fixed id="applyDeckRules"/></button>
        </footer>
    {/if}
</div>

<style>
    .configuration {flex:1;display:flex;flex-direction:column;min-height:0;--pad:clamp(12px,2vw,22px);}
    .editor {flex:1;overflow:auto;overscroll-behavior:contain;min-height:0;scrollbar-width:thin;}
    .game-form {margin:0;gap:16px;padding:14px var(--pad) 4px;}
    .game-form label.preset {grid-template-columns:3.25em minmax(0,1fr);gap:6px;align-items:center;font-size:16px;}
    .preset select {background:var(--field);color:var(--ink);border-left:3px solid var(--accent);font-size:16px;}
    .rule-grid {border:0;margin:0;padding:0;min-width:0;grid-template-columns:repeat(2,minmax(0,1fr));gap:14px 24px;}
    .group:last-child {grid-area:1/2/3;}
    .group h3 {
        display:flex;align-items:center;gap:10px;margin:0;font-size:15px;line-height:32px;
        color:var(--ink);background:var(--veil);
    }
    .group h3 span {font:650 13px var(--latin);padding:5px 12px 5px 8px;color:white;background:var(--accent);clip-path:polygon(0 0,100% 0,79% 100%,0 100%);}
    .group:last-child h3 span {background:var(--pink);}
    .game-form label.rule {
        display:flex;align-items:center;justify-content:space-between;min-height:50px;min-width:0;
        padding:3px 4px 3px 8px;border-bottom:1px solid var(--line);color:var(--ink);cursor:pointer;
    }
    .rule:is(:hover,:focus-within) {background:var(--item-hover);}
    .rule:has(:disabled) {opacity:.68;cursor:default;}
    .rule :global(.caption-frame) {flex:1;line-height:1.35;--caption-height:2lh;}
    .rule select {width:min(56%,154px);background-color:var(--field);border:1px solid var(--hairline);}
    .rule input[type=checkbox] {
        appearance:none;cursor:pointer;flex:none;display:grid;align-content:center;width:48px;height:26px;
        margin:0;padding:3px;background:var(--field);border:1px solid var(--control-line);clip-path:polygon(5px 0,100% 0,100% calc(100% - 5px),calc(100% - 5px) 100%,0 100%,0 5px);
    }
    .rule input::before {content:'';width:18px;height:18px;background:#7d93a3;clip-path:polygon(4px 0,100% 0,100% 78%,78% 100%,0 100%,0 22%);}
    .rule input:checked {background:var(--accent);border-color:var(--accent);}
    .rule input:checked::before {translate:22px 0;background:white;}
    .rule input:focus-visible {outline-offset:-3px;outline:2px solid #fff;}
    @media(prefers-reduced-motion:no-preference){.rule input::before {transition:translate .16s ease-out;}}
    @media(forced-colors:active){.rule input[type=checkbox]{appearance:auto;clip-path:none;}.rule input::before{display:none;}}
    .role-counts {margin-block:10px;gap:6px;grid-template-columns:repeat(auto-fit,minmax(min(100%,176px),1fr));}
    .role-counts :global(.caption-frame) {line-height:1.35;--caption-height:2lh;}
    .role-counts label {grid-template-columns:1fr 56px;align-items:center;padding-left:8px;background:var(--field);font-weight:500;color:var(--muted);}
    .role-counts .included {color:var(--ink);background:var(--item-selected);box-shadow:inset 2px 0 var(--accent);}
    .game-form summary {display:flex;align-items:center;justify-content:space-between;min-height:44px;font-weight:600;padding-left:6px;}
    .game-form summary::after {content:'＋';font-size:20px;color:var(--accent);}
    details[open] summary::after {content:'−';}
    footer {
        flex:none;display:flex;align-items:center;justify-content:space-between;gap:8px;padding:12px var(--pad);
        background:var(--sheet);border-top:1px solid var(--hairline);
    }
    footer small {color:var(--muted);font-variant-numeric:tabular-nums;}
    footer .invalid {color:var(--pink);}
    footer button {min-width:38%;padding-inline:8px;font-weight:700;}
    @media(max-width:640px) {
        .rule-grid {grid-template-columns:1fr;}
        .group:last-child {grid-area:auto;}
    }
    @media(max-width:460px) {
        footer {flex-direction:column;gap:5px;padding-block:8px;}
        footer button {width:100%;}
    }
</style>

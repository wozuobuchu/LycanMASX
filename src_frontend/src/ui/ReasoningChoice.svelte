<script lang="ts">
    import Caption from './components/Caption.svelte';
    import { effortLabel } from './game-labels';
    import { providers, type Provider, type ReasoningEffort } from '../ai/providers';
    let { provider, value = $bindable(), disabled = false }: {
        provider: Provider; value: ReasoningEffort; disabled?: boolean;
    } = $props();
    const group = $props.id();
</script>

<fieldset {disabled}>
    <legend><Caption id="reasoning"/></legend>
    <div>
        {#each providers[provider].efforts as effort}
            <label><input type="radio" name={group} value={effort} bind:group={value} />
                <span>{effortLabel(effort)}</span></label>
        {/each}
    </div>
</fieldset>

<style>
    fieldset { margin:0; padding:0; min-width:0; border:0; }
    legend { margin-bottom:5px; padding:0; font-size:14px; font-weight:600; }
    legend,legend :global(.caption-frame) { width:100%; }
    div { display:inline-flex; flex-wrap:wrap; padding:3px; background:var(--raised); gap:2px; }
    label { position:relative; display:block; cursor:pointer; }
    label input { position:absolute; opacity:0; inset:0; width:100%; height:100%; margin:0; z-index:1; cursor:pointer; }
    span { display:grid; min-width:44px; min-height:44px; place-items:center; padding-inline:8px; }
    input:checked + span { background:var(--plum); color:var(--panel); }
    input:focus-visible + span { outline:2px solid var(--accent); outline-offset:2px; }
    @media(forced-colors:active) {
        input:checked + span { forced-color-adjust:none; background:Highlight; color:HighlightText; }
        input:focus-visible + span { outline-color:Highlight; }
    }
</style>

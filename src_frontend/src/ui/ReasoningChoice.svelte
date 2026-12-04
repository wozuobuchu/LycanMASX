<script lang="ts">
    import { providers, effortLabel, type Provider, type ReasoningEffort } from '../ai/providers';
    let { provider, value = $bindable(), disabled = false }: {
        provider: Provider; value: ReasoningEffort; disabled?: boolean;
    } = $props();
    const group = $props.id();
</script>

<fieldset {disabled}>
    <legend>思考强度</legend>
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
    div { display:inline-flex; padding:3px; background:var(--raised); border-radius:6px; gap:2px; }
    label { position:relative; display:block; cursor:pointer; }
    label input { position:absolute; opacity:0; inset:0; width:100%; height:100%; margin:0; z-index:1; cursor:pointer; }
    span { display:grid; min-width:60px; min-height:36px; place-items:center; border-radius:4px; padding-inline:10px; }
    input:checked + span { background:var(--plum); color:white; }
    input:focus-visible + span { outline:2px solid var(--control-line); outline-offset:2px; }
</style>

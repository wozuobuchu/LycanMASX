<script lang="ts">
    import Caption from './components/Caption.svelte';
    import { defaultText as base } from '../i18n/index.ts';
    import type { IdentityMark } from './seat-marks.svelte';
    const samples={villager:base('villagerMark'),divine:base('powerMark'),wolf:base('wolves'),unsure:base('unsure')};
    let {mark, compact=false}:{mark:IdentityMark; compact?:boolean} = $props();
</script>

<span class={['stamp', { compact }]} data-ink={mark.id} aria-hidden="true">
    <svg viewBox="0 0 32 36" fill="none" stroke-linecap="round" stroke-linejoin="round" focusable="false">
        <path fill="currentColor" d="M1 10 12 1h19v23l-11 10H1Z"/>
        <path fill="var(--hairline)" opacity=".4" d="M1 10 12 1h8L1 24Zm30 4v10L20 34H15Z"/>
        <g fill="var(--raised)">
            {#if mark.id==='villager'}
                <path d="M16 7q5.3 5 0 9.5Q11 12 16 7Zm-7 5.5q6.3.3 6.4 7-5.8-.7-6.4-7Zm14 0q-6.3.3-6.4 7 5.8-.7 6.4-7ZM9.7 19q5.7 0 5.7 6-5.3-1-5.7-6Zm12.6 0q-5.7 0-5.7 6 5.3-1 5.7-6Z"/>
                <path stroke="var(--raised)" stroke-width="1.5" d="M16 15v12"/>
            {:else if mark.id==='divine'}
                <path d="m16 6 2.7 7.3L25 16l-6.3 2.7L16 26l-2.7-7.3L7 16l6.3-2.7Z"/>
                <path fill="currentColor" d="m16 12 2.3 4-2.3 4-2.3-4Z"/>
                <path stroke="var(--raised)" stroke-width="1.4" d="m9 9 2 2m12-2-2 2M9 23l2-2m12 2-2-2"/>
            {:else if mark.id==='wolf'}
                <path d="m7.7 8.2 6 4 2.3-.9 2.3.9 6-4-.8 8.3 1.5 2.3-4.4 2.5-3.3 4.5h-2.6l-3.3-4.5L7 18.8l1.5-2.3Z"/>
                <path fill="currentColor" d="m10 12 2.2 1.9-2 .9Zm12 0-2.2 1.9 2 .9Zm-12 5 4.4 1.3-.3 1.6-2.3-1Zm12 0-4.4 1.3.3 1.6 2.3-1Zm-8 5.1h4L16 24.5Z"/>
            {:else}
                <path stroke="var(--raised)" stroke-width="2.9" fill="none" d="M11 13a5 5 0 0 1 10 0c0 4.3-5 4.3-5 8"/>
                <path d="m16 23 2.1 2.1-2.1 2.1-2.1-2.1Z"/>
            {/if}
        </g>
    </svg>
    <span><Caption value={compact ? mark.short : mark.label} sample={compact ? base('villagerShort') : samples[mark.id]}/></span>
</span>

<style>
    .stamp { display:inline-flex; flex-direction:column; align-items:center; gap:3px; color:var(--accent); white-space:nowrap; font:700 14px/1.2 var(--title-font); }
    [data-ink="divine"] { color:color-mix(in srgb,var(--accent),var(--pink)); }
    [data-ink="wolf"] { color:var(--pink); }
    [data-ink="unsure"] { color:var(--muted); }
    svg { display:block; width:29px; height:auto; flex:none; }
    .compact {
        flex-direction:row; justify-content:center; gap:3px; font-size:13px;
        width:100%; height:100%; background:var(--silver); border:1px solid var(--hairline);
        clip-path:polygon(6px 0,100% 0,100% calc(100% - 6px),calc(100% - 6px) 100%,0 100%,0 6px);
    }
    .compact svg { width:17px; }
</style>

<script lang="ts">
    import type { IdentityMark } from './seat-marks.svelte';
    let {mark, compact=false}:{mark:IdentityMark; compact?:boolean} = $props();
</script>

<span class="stamp" class:compact data-ink={mark.id} aria-hidden="true">
    <svg viewBox="0 0 32 36" fill="none" stroke-linecap="round" stroke-linejoin="round" focusable="false">
        <path fill="currentColor" d="M3 2h26v18c0 6.5-5.8 10.5-13 14C8.8 30.5 3 26.5 3 20Z"/>
        <path stroke="#fff1cd" opacity=".55" stroke-width=".8" d="M5.5 4.5h21v15.3c0 5-4.7 8.7-10.5 11.6-5.8-2.9-10.5-6.6-10.5-11.6Z"/>
        <g fill="#fff1d1">
            {#if mark.id==='villager'}
                <path d="M16 7q5.3 5 0 9.5Q11 12 16 7Zm-7 5.5q6.3.3 6.4 7-5.8-.7-6.4-7Zm14 0q-6.3.3-6.4 7 5.8-.7 6.4-7ZM9.7 19q5.7 0 5.7 6-5.3-1-5.7-6Zm12.6 0q-5.7 0-5.7 6 5.3-1 5.7-6Z"/>
                <path stroke="#fff1d1" stroke-width="1.5" d="M16 15v12"/>
            {:else if mark.id==='divine'}
                <path d="m16 6 2.7 7.3L25 16l-6.3 2.7L16 26l-2.7-7.3L7 16l6.3-2.7Z"/>
                <path fill="currentColor" d="m16 12 2.3 4-2.3 4-2.3-4Z"/>
                <path stroke="#fff1d1" stroke-width="1.4" d="m9 9 2 2m12-2-2 2M9 23l2-2m12 2-2-2"/>
            {:else if mark.id==='wolf'}
                <path d="m7.7 8.2 6 4 2.3-.9 2.3.9 6-4-.8 8.3 1.5 2.3-4.4 2.5-3.3 4.5h-2.6l-3.3-4.5L7 18.8l1.5-2.3Z"/>
                <path fill="currentColor" d="m10 12 2.2 1.9-2 .9Zm12 0-2.2 1.9 2 .9Zm-12 5 4.4 1.3-.3 1.6-2.3-1Zm12 0-4.4 1.3.3 1.6 2.3-1Zm-8 5.1h4L16 24.5Z"/>
            {:else}
                <path stroke="#fff1d1" stroke-width="2.9" fill="none" d="M11 13a5 5 0 0 1 10 0c0 4.3-5 4.3-5 8"/>
                <path d="m16 23 2.1 2.1-2.1 2.1-2.1-2.1Z"/>
            {/if}
        </g>
    </svg>
    <span>{compact ? mark.short : mark.label}</span>
</span>

<style>
    .stamp { display:inline-flex; flex-direction:column; align-items:center; gap:3px; color:#43614e; white-space:nowrap; font:700 14px/1.2 var(--title-font); }
    [data-ink="divine"] { color:#866028; }
    [data-ink="wolf"] { color:#884553; }
    [data-ink="unsure"] { color:#52627b; }
    svg { display:block; width:29px; height:auto; flex:none; }
    .compact { flex-direction:row; gap:2px; font-size:12px; }
    .compact svg { width:17px; }
</style>

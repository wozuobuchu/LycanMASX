<script lang="ts">
    import { t } from '../i18n/ui.ts';
    import type { Snippet } from 'svelte';
    let { children, onclose }: { children: Snippet; onclose?: () => void } = $props();
    let dismissed = $state(false);
</script>

{#if !dismissed}
    <div class="game-notice">
        <div role="status">{@render children()}</div>
        <button aria-label={t('dismiss')} onclick={()=>{dismissed=true; onclose?.();}}>×</button>
    </div>
{/if}

<style>
    .game-notice {
        pointer-events:none; display:flex; align-items:center; justify-content:space-between; gap:12px;
        margin:0 auto 5px; padding:2px 4px 2px 14px;
    }
    [role=status] {min-width:0;max-height:19dvh; overflow:auto; pointer-events:auto;}
    .game-notice > button {flex:none;border:0; background:none; color:inherit; pointer-events:auto; min-width:44px; padding:0; font-size:22px;}
    .game-notice > button:hover {color:var(--red);}
</style>

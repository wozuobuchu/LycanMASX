<script lang="ts">
    import type { Snippet } from 'svelte';
    let { children, onclose }: { children: Snippet; onclose?: () => void } = $props();
    let dismissed = $state(false);
</script>

{#if !dismissed}
    <div class="game-notice">
        <div role="status">{@render children()}</div>
        <button aria-label="关闭提示" onclick={()=>{dismissed=true; onclose?.();}}>×</button>
    </div>
{/if}

<style>
    .game-notice {
        pointer-events:none; display:flex; align-items:center; justify-content:space-between; gap:12px;
        margin:0 auto 5px; padding:2px 4px 2px 14px; box-shadow:0 10px 34px #09142045;
    }
    [role=status] {color:#ffe9ef; max-height:19dvh; overflow:auto; pointer-events:auto;}
    .game-notice button {pointer-events:auto; min-width:44px; padding:0; font-size:22px;}
</style>

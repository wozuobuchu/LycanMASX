<script lang="ts">
    let { name }: { name: 'help' | 'guide' | 'ai' | 'forward' | 'back' | 'close' | 'replay' } = $props();
</script>

<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"
    stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">
    {#if name === 'help'}
        <circle cx="12" cy="12" r="9" />
        <path d="M9.5 9a2.5 2.5 0 0 1 5 .2c0 2-2.5 2.1-2.5 4.3m0 3h.01" />
    {:else if name === 'guide'}
        <path d="M4 5.5q4.5-1.5 8 1 3.5-2.5 8-1v13q-4.5-1.5-8 1-3.5-2.5-8-1Zm8 1v13" />
    {:else if name === 'ai'}
        <path d="M12 2.5C13 8 15 11 21.5 12 15 13 13 16 12 21.5 11 16 9 13 2.5 12 9 11 11 8 12 2.5Z" />
    {:else if name === 'replay'}
        <path d="M3.5 5.5V11H9m-5.2-.3a8.3 8.3 0 1 1 1.5 6.3M12 7v5l3 2" />
    {:else if name === 'close'}
        <path d="m6 6 12 12M18 6 6 18" />
    {:else}
        <path d="M4 12h16m-6-6 6 6-6 6" transform={name === 'back' ? 'rotate(180 12 12)' : undefined} />
    {/if}
</svg>

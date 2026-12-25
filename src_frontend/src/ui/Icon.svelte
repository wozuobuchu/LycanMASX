<script lang="ts">
    let { name }: { name: 'help' | 'guide' | 'ai' | 'language' | 'forward' | 'back' | 'close' | 'replay' } = $props();
</script>

<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"
    stroke-linecap="square" stroke-linejoin="miter" aria-hidden="true" focusable="false">
    {#if name === 'help'}
        <path d="M3 8l5-5h13v13l-5 5H3Z"/>
        <path d="M9.5 9a2.5 2.5 0 0 1 5 .2c0 2-2.5 2.1-2.5 4.3m0 3h.01" />
    {:else if name === 'guide'}
        <path d="M2 6l10 3 10-3v13l-10 2-10-2Zm10 3v12M5 3l7 2 7-2" />
    {:else if name === 'ai'}
        <path d="M12 2L16 9 22 12 16 15 12 22 8 15 2 12 8 9ZM4 4l2 2m12 12 2 2M12 10v4"/>
    {:else if name === 'language'}
        <circle cx="12" cy="12" r="10"/><ellipse cx="12" cy="12" rx="4.5" ry="10"/>
        <path d="M2 12h20M4 6.5Q12 10 20 6.5M4 17.5Q12 14 20 17.5"/>
    {:else if name === 'replay'}
        <path d="M3 5v6h6M3 11l5-8h9l5 9-5 9H8l-3-5m7-9v5l3 2"/>
    {:else if name === 'close'}
        <path d="M4 12h16" stroke-width="3" transform="skewX(-20) translate(4 0)"/>
    {:else}
        <path d="M4 12h16m-6-6 6 6-6 6" transform={name === 'back' ? 'rotate(180 12 12)' : undefined} />
    {/if}
</svg>

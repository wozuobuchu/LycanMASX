<script lang="ts">
    import { t } from '../../i18n/ui.ts';
    import { tick } from 'svelte';
    import { roles, type RoleId } from '../catalog.ts';
    import { previewsFor } from '../RoleCardArt.svelte';
    import { eyes, roleTone } from './palette';
    import RoleEmblem from '../RoleEmblem.svelte';

    let { keys, role, choose, step }: {
        keys: readonly RoleId[]; role: RoleId; choose: (key:RoleId) => void; step: (delta:number) => void;
    } = $props();
    let strip: HTMLDivElement;
    let broken = $state<string[]>([]);

    function centerSelected() {
        if (!strip?.isConnected) return;
        const selected = strip.querySelector<HTMLElement>('[aria-current=true]');
        if (selected) strip.scrollLeft = selected.offsetLeft + (selected.offsetWidth - strip.clientWidth) / 2;
    }

    function scrollStrip(event: WheelEvent) {
        if (event.ctrlKey || event.metaKey || event.shiftKey || event.deltaX || !event.deltaY) return;
        event.preventDefault();
        const unit = event.deltaMode === WheelEvent.DOM_DELTA_PAGE ? strip.clientWidth
            : event.deltaMode === WheelEvent.DOM_DELTA_LINE ? 16 : 1;
        strip.scrollLeft += event.deltaY * unit;
    }

    $effect(() => {
        const current = role;
        tick().then(() => {
            if (role === current) centerSelected();
        });
    });
</script>

<nav aria-label={t('changeRole')}>
    <div class="arrows">
        <button aria-label={t('previousRole')} onclick={() => step(-1)}><span>❮</span></button>
        <button aria-label={t('nextRole')} onclick={() => step(1)}><span>❯</span></button>
    </div>
    <div class="strip" bind:this={strip} bind:clientWidth={null, centerSelected} onwheel={scrollStrip}>
        {#each keys as key (key)}
            {const preview = $derived(previewsFor(key))}
            {const [x,y] = $derived(eyes[key.replace(/^awakened_/,'') as RoleId] ?? [50,34])}
            <button class="thumb" style:--hue={roleTone[key]} title={roles[key].name} aria-label={t('switchTo', {role:roles[key].name})}
                aria-current={key === role ? 'true' : undefined} tabindex={key === role ? 0 : -1} onclick={() => choose(key)}>
                <span>
                    {#if preview && !broken.includes(preview)}
                        <img alt="" src={preview} style:left={50 - x * 1.72 + '%'} style:top={43 - y * 2.36 + '%'}
                            onerror={() => broken = [...broken,preview]}/>
                    {:else}
                        <RoleEmblem role={key}/>
                    {/if}
                    {#if key.startsWith('awakened_')}<b aria-hidden="true">✦</b>{/if}
                </span>
            </button>
        {/each}
    </div>
</nav>

<style>
    nav { min-width:0; display:flex; flex-direction:column; align-items:end; gap:8px; }
    .arrows {display:flex; gap:16px;}
    button {border:0; background:transparent; padding:0; color:var(--role-ink); font:inherit;}
    .arrows button {position:relative; isolation:isolate; width:56px; height:46px; font-size:19px;}
    .arrows button::before {
        content:''; position:absolute; inset:0; z-index:-1; background:var(--control); border-left:6px solid var(--control-line);
        clip-path:polygon(17% 0,100% 0,100% 56%,78% 100%,0 100%,0 40%);
    }
    .arrows button+button::before { transform:scale(-1); }
    .arrows button:hover::before {background:var(--raised); border-color:var(--tint);}
    .strip {
        --fade:calc(var(--size) * .42);
        position:relative; display:flex; gap:var(--gap,10px); width:100%; min-width:0; overflow:auto hidden;
        /* Keep the first and last selection frames clear of the fade, including on keyboard focus. */
        padding:4px calc(var(--fade) + 4px); scroll-padding-inline:calc(var(--fade) + 4px);
        mask-image:linear-gradient(to right,transparent,#000 var(--fade),#000 calc(100% - var(--fade)),transparent);
        scrollbar-width:none; overscroll-behavior:contain;
    }
    .thumb { position:relative; flex:0 0 var(--size,86px); aspect-ratio: .935; }
    .thumb span {
        position:absolute; inset:2px; overflow:hidden; border:1px solid #7393a4a3;
        background:linear-gradient(140deg,#f7ffff 12%,color-mix(in srgb,var(--hue) 36%,#d3e4e9));
        display:grid; place-items:center; --emblem-width:80%;
        clip-path:polygon(0 0,100% 0,100% 82%,92% 100%,8% 100%,0 82%);
    }
    .thumb img { position:absolute; width:172%; max-width:none; }
    b {position:absolute; right:0; top:0; padding:0 3px; background:var(--ink); color:#ffef9a;}
    .thumb:hover span { border-color:var(--hue); filter:brightness(1.2); }
    .thumb[aria-current] span {border-color:var(--tint); box-shadow:inset 0 -12px 16px color-mix(in srgb,var(--tint) 40%,transparent);}
    .thumb[aria-current]::before {
        content:''; position:absolute; inset:-2px; border:2px solid var(--role-ink);
        --edge:linear-gradient(90deg,black 10px,transparent 10px calc(100% - 10px),black 0);
        mask:var(--edge) top/100% 10px no-repeat,var(--edge) bottom/100% 10px no-repeat;
    }
    .thumb:focus-visible {outline-offset:-1px;}
    @media(max-height:620px),(max-width:880px) {
        nav {flex-direction:row-reverse; align-items:center;}
        .arrows button {width:44px;height:44px;}
    }
    @media(max-width:880px) { .arrows {gap:10px;} }
    @media(hover:hover) and (prefers-reduced-motion:no-preference) {
        /* Keep the full hit targets stationary under a pointer at their inner edges. */
        .arrows span {display:inline-block; transition:translate .16s;}
        .arrows button:first-child:hover span {translate:-3px;}
        .arrows button:last-child:hover span {translate:3px;}
    }
</style>

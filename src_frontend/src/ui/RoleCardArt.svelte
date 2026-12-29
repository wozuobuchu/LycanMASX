<script module lang="ts">
    const portraits = import.meta.glob<string>('../../assets/roles/*.{png,svg,webp}', {
        eager: true, query: '?url&no-inline', import: 'default',
    });
    const previews = import.meta.glob<string>('../../assets/roles/*.{png,webp}', {
        eager: true, query: '?w=160&format=webp&quality=85', import: 'default',
    });
    const portraitsHD = import.meta.glob<string>('../../assets/roles/*.{png,webp}', {
        eager: true, query: '?w=384&format=webp&quality=85', import: 'default',
    });
    function sourceFile(role:string) {
        const original = role.replace(/^awakened_/, '');
        return ['png', 'svg', 'webp'].map(ext => '../../assets/roles/' + original + '.' + ext).find(path => portraits[path]);
    }
    export function previewsFor(role:string) {
        const file = sourceFile(role);
        return file && (previews[file] ?? portraits[file]);
    }
</script>

<script lang="ts">
    import type { RoleId } from '../data/catalog';
    import RoleEmblem from './RoleEmblem.svelte';

    let { role, bust = false, detail = false, stage = false, emblemFallback = false }: { role: RoleId; bust?: boolean; detail?: boolean; stage?: boolean; emblemFallback?: boolean } = $props();
    let portraitRole = $derived(role.replace(/^awakened_/, ''));
    let file = $derived(sourceFile(role));
    let portrait = $derived(file && portraits[file]);
    let preview = $derived(previewsFor(role));
    let failed = $state<string>();
    let lowRes = $state<string>();
    const bustUrl = $derived(bust && file && lowRes !== file ? portraitsHD[file] : undefined);
    let loaded = $state<string>();
    let detailPortrait = $derived(loaded === portrait ? portrait : preview);

    // A background layer cannot fire a DOM error on the card itself.
    $effect(() => {
        if (!detail || !preview || loaded === portrait) return;
        const thumb = preview;
        const image = new Image();
        image.onerror = () => { failed = thumb; };
        image.src = thumb;
        return () => { image.onerror = null; };
    });

    // Keep the preview visible until the full portrait loads, including while offline.
    $effect(() => {
        if (!detail || !portrait || portrait === preview) return;
        const url = portrait;
        const image = new Image();
        image.onload = () => { loaded = url; };
        image.src = url;
        return () => { image.onload = null; };
    });
</script>

<!-- Paint the enlarged transparent portrait with its backing to avoid diagonal seams on reopen. -->
<span class={['role-art', { 'stage-art': stage, missing: !preview || (failed === preview && loaded !== portrait) }]}
    aria-hidden="true" style:--detail-portrait={detail && detailPortrait ? `url("${detailPortrait}")` : undefined}>
    {#if preview && failed !== preview && !detail}<img src={bustUrl ?? preview} onerror={() => { if (bustUrl) lowRes = file; else failed = preview; }} alt="" decoding="async" width="64" height="96" />{/if}
    {#if detail}
        <span class="seal">
            {#if stage}
                <svg class="halo" viewBox="-100 -100 200 200" fill="none" stroke="currentColor" stroke-width=".42">
                    <circle r="77" stroke-dasharray="1 2" opacity=".75"/>
                    <circle r="72" opacity=".45"/>
                    {#each Array(8) as _, i}
                        <g transform={'rotate(' + i * 45 + ')'}>
                            <path d="M0 -86 26 -66 50 -64 34 -53" opacity=".5"/>
                            <path d="M-2 -68 0 -96 2 -68 0 -61Z" fill="currentColor" fill-opacity=".55"/>
                            <path d="M-14 -82 -11 -74 -14 -72Z" fill="currentColor" opacity=".7"/>
                            <path d="M-27 -61 -4 -70 0 -65 4 -70 27 -61" opacity=".8"/>
                        </g>
                    {/each}
                </svg>
            {/if}
            <RoleEmblem {role}/>
        </span>
    {:else if (!portrait || failed === preview) && emblemFallback}
        <span class="fallback"><RoleEmblem {role} /></span>
    {/if}
    {#if portraitRole !== role}
        <svg class="awakening-mark" viewBox="0 0 40 50" aria-hidden="true" focusable="false">
            <path fill="#241329" stroke="#ffdda2" d="M1 0h38l-4 27-15 22L5 27Z"/>
            <path fill="#ffb1c8" d="M1 0 20 15 39 0 22 25 20 42 18 25Z"/>
            <path fill="#ffefaa" d="M20 3 24 17 35 20 24 23 20 38 16 23 5 20 16 17Z"/>
            <path fill="#fff" d="M20 4v33l-4-14-11-3 11-3Z"/>
        </svg>
    {/if}
</span>

<style>
    .role-art {
        position: relative;
        display: block;
        width: 100%;
        aspect-ratio: 2 / 3;
        overflow: hidden;
        border-radius: var(--control-radius);
        background-image: var(--detail-portrait, none), url('../../assets/card-background.svg?no-inline');
        background-position: center;
        background-size: contain;
        background-repeat: no-repeat;
    }
    .role-art img, .role-art::after {
        position: absolute;
        inset: 0;
        width: 100%;
        height: 100%;
        pointer-events: none;
    }
    .role-art img { object-fit: contain; }
    .seal { position: absolute; inset: auto auto 5% 7%; width: 20%; --emblem-width: 100%; }
    .fallback { position: absolute; top: 50%; left: 50%; transform: translate(-50%, -50%); width: 44%; --emblem-width: 100%; }
    .awakening-mark { position: absolute; top: 1px; left: 9%; width: clamp(9px, 25%, 46px); height: auto; pointer-events: none; }
    .role-art::after {
        content: '';
        background: url('../../assets/card-frame.svg?no-inline') center / 100% 100% no-repeat;
    }
    .stage-art::after {display:none;}
    .stage-art .seal {isolation:isolate;bottom:max(6%,min(5cqw,28px)); width:min(14%,80px); filter:drop-shadow(0 4px 8px #010916aa);}
    /* The portrait overshoots the stage. Anchor to its container before applying animated scale and rotation. */
    .stage-art.missing .seal {inset:50% auto auto 50cqw; width:min(58cqw,54cqh); translate:-50% -50%; filter:drop-shadow(0 0 20px #648cb466);}
    .halo {position:absolute; inset:-30%; width:160%; z-index:-1; color:var(--tint); background:radial-gradient(circle,currentColor,transparent 66%);}
    @media(prefers-reduced-motion:no-preference) {
        .stage-art .seal {animation:assemble .52s ease-out, breathe 4.8s .52s ease-in-out infinite alternate; animation-play-state:var(--motion-state,running);}
        .stage-art .seal::after {
            content:"";position:absolute;inset:-18%;pointer-events:none;
            background:linear-gradient(115deg,transparent 41%,#e4feff87 50%,transparent 59%) 130% 0 / 480% 100%;
            clip-path:polygon(50% 0,89% 23%,100% 55%,50% 99%,0 59%,14% 29%);
            animation:glint 6.4s ease-in-out infinite;animation-play-state:var(--motion-state,running);
        }
        @keyframes assemble {from {scale:.73;opacity:0;rotate:-12deg;}}
        @keyframes breathe {to {scale:1.035;}}
        @keyframes glint {0%,73% {background-position:130% 0} 96%,100% {background-position:-30% 0}}
        .halo {animation:orbit 95s linear infinite; animation-play-state:var(--motion-state,running);}
        @keyframes orbit {to {transform:rotate(360deg);}}
    }
    .stage-art .awakening-mark {left:6%; width:min(10%,48px);}
</style>

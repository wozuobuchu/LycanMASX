<script lang="ts">
    import type { RoleId } from '../../data/catalog';
    import RoleCardArt from '../RoleCardArt.svelte';
    import { portraitTop } from './palette';

    let { role }: { role: RoleId } = $props();
</script>

<div class="stage" aria-hidden="true" style:--portrait-top={portraitTop(role)}>
    <div class="haze"></div>
    <svg viewBox="0 0 540 660" preserveAspectRatio="none">
        <path fill="currentColor" opacity=".1" d="M0 163 145 320 0 634ZM90 0 305 148 211 0ZM540 258 460 630 540 536Z"/>
        <path fill="none" opacity=".34" stroke="currentColor" d="M0 152 145 320 0 632M54 0 305 148 194 0M540 258 460 630 540 536M539 50 380 350 463 232"/>
        <path fill="currentColor" d="M30 83h26v1H30v26h-1V82Zm432 0h-25v1h24v26h1ZM30 432v25h26v1H29v-26Zm432 0v26h-25v-1h24v-25Z"/>
    </svg>
    {#key role}
        <RoleCardArt {role} detail stage/>
    {/key}
</div>

<style>
    .stage {
        --bleed:clamp(10px,50dvh - 368px,44px);
        position:absolute; inset:0 51% 0 0; color:var(--tint); container-type:size;
        background:linear-gradient(135deg,#eff9ff2b 52%,#d1ebf14f),var(--role-wash),linear-gradient(transparent 48%,#dceef6cc);
    }
    /* Swipes on the illustration must reach the folio even outside its text column. */
    .stage > * {pointer-events:none;}
    .stage::before {
        content:'';position:absolute;inset:0;
        clip-path:polygon(0 62%,18% 88%,6% 82%,24% 100%,0 100%,0 0,31% 0,0 18%,0 0,100% 0,100% 100%,71% 100%,98% 75%,91% 78%,100% 42%,100% 0);
        background:var(--facet),linear-gradient(156deg,#faffffdf,#a4c5d23b 46%,#ffffffaa 78%,var(--tint));
    }
    .stage svg {position:absolute; inset:0; width:100%; height:100%;}
    .haze {position:absolute; inset:12.5% 14.5% 30.6% 5.5%; opacity:.76; background:var(--dots),linear-gradient(112deg,color-mix(in srgb,currentColor 28%,transparent),transparent);}
    .stage :global(.role-art.stage-art) {
        position:absolute; inset:0 auto 0 0; width:calc(100% + min(6%,var(--side) - 4px));
        aspect-ratio:auto; overflow:visible;
        background-image:var(--detail-portrait,none);
        background-size:min(100%, (100cqh + var(--bleed)) / (1.5 * (1 - var(--portrait-top)))) auto;
        background-position:center bottom;
    }
    /* Only the illustration extends above the panel. Keep the fallback seal centred. */
    .stage :global(.stage-art:not(.missing)) {
        top:calc(-1 * var(--bleed));
    }
    @media(max-width:700px) {
        .stage {
            --bleed:10px; position:relative; width:100%; margin-top:var(--bleed);
            height:calc(clamp(166px,36dvh,362px) - var(--bleed));
            /* Horizontal page transitions must stay inside the vertical reader. */
            overflow-x:clip;
        }
        .stage :global(.role-art.stage-art) {width:100%;}
    }
    @media(prefers-reduced-motion:no-preference) {
        .stage :global(.role-art) {animation:unfold .23s ease-out;}
        @keyframes unfold {from {opacity:.15; translate:var(--arrival) 0;}}
    }
</style>

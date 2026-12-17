<script lang="ts">
    import type { RoleId } from '../../data/catalog';
    import RoleCardArt from '../RoleCardArt.svelte';
    import { eyes } from './palette';

    let { role }: { role: RoleId } = $props();
    let focus = $derived(eyes[role.replace(/^awakened_/, '') as RoleId] ?? [50,35]);
</script>

<div class="stage" aria-hidden="true" style:--eye={focus[1] / 100}>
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
        position:absolute; inset:0 51% 0 0; color:var(--tint); pointer-events:none; container-type:size;
        background:linear-gradient(135deg,#eff9ff0e 52%,#0913222e),linear-gradient(transparent 65%,#07101acc);
    }
    .stage svg {position:absolute; inset:0; width:100%; height:100%;}
    .haze {position:absolute; inset:12.5% 14.5% 30.6% 5.5%; opacity:.76; background:var(--dots),linear-gradient(112deg,color-mix(in srgb,currentColor 28%,transparent),transparent);}
    .stage :global(.role-art.stage-art) {
        position:absolute; inset:0 auto 0 0; height:100%; width:106%; aspect-ratio:auto; overflow:visible;
        background-image:var(--detail-portrait,none);
        background-repeat:no-repeat;
        /* Keep the upper and lower edges of the 2:3 source outside the stage, even on tall tablets. */
        --portrait-width:clamp(66.667cqh,106cqw,99cqh);
        --portrait-height:calc(var(--portrait-width) * 1.5);
        background-size:var(--portrait-width) auto;
        background-position:center clamp(100cqh - var(--portrait-height),32cqh - var(--portrait-height) * var(--eye),0px);
    }
    @media(max-width:700px) {
        .stage {position:relative; width:100%; height:clamp(166px,36dvh,362px); overflow:hidden;}
        .stage :global(.role-art.stage-art) { width:100%; --portrait-width:clamp(66.667cqh,100cqw,99cqh); }
    }
    @media(prefers-reduced-motion:no-preference) {
        .stage :global(.role-art) {animation:unfold .23s ease-out;}
        @keyframes unfold {from {opacity:.15; translate:var(--arrival) 0; clip-path:inset(0 max(0px,var(--arrival)) 0 0);}}
    }
</style>

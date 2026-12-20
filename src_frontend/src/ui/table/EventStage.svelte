<script lang="ts">
    import type { Participant } from '../../protocol/messages';
    import type { RoleId } from '../../data/catalog';
    import SpeakerBanner from './SpeakerBanner.svelte';
    import type { Announcement } from '../judge-playback';
    import { roleTone, eyes } from '../guide/palette';
    import RoleCardArt from '../RoleCardArt.svelte';

    // Only a public card_revealed cue may request role art. Speech never reads the participant's role.
    let { speaker, item }: {
        speaker?: Pick<Participant, 'seat' | 'user_id' | 'avatar' | 'display_name'>;
        item: Announcement | null;
    } = $props();
    const cue = $derived(item?.stream === 'public' ? item : null);
    const exposed = $derived(cue?.motion === 'reveal' ? cue.role : undefined);
    const gaze = $derived(exposed && eyes[exposed.replace(/^awakened_/, '') as RoleId]);
</script>

{#if exposed}
    {#key cue}
        <div class="apparition" aria-hidden="true" style:--tint={roleTone[exposed]} style:--focus={gaze ? gaze[1]+'%' : '32%'}>
            <RoleCardArt role={exposed} bust emblemFallback/>
        </div>
    {/key}
{:else if speaker}
    {#key speaker.user_id}
        <SpeakerBanner {speaker}/>
    {/key}
{/if}
{#if cue}
    {#key cue}
        {#if ['shot','burst','duel','out'].includes(cue.motion)}
            <svg aria-hidden="true" class="impact" data-impact={cue.motion} viewBox="-100 -100 200 200" fill="none" stroke="currentColor">
                {#if cue.motion==='duel'}
                    {#each [1,-1] as side}
                        <g transform={'scale('+side+' 1)'}>
                            <path class="blade" d="M-119 -61 -38 -24 68 49 4 15 -70 -26Z" fill="currentColor" stroke-width=".4"/>
                        </g>
                    {/each}
                {:else}
                    <circle r="30" stroke-width=".7" stroke-dasharray="30 4 3 4"/>
                    {#each [0,56,118,172,225,307] as angle,i}
                        <g transform={'rotate('+angle+') scale('+(1-i%3*.15)+')'}>
                            <path class="crack" d="M1 0 21 -18 23 -27 46 -45 47 -52 89 -93M23 -27 35 -51 29 -71M46 -45 59 -48 79 -63" pathLength="1"/>
                            <path class="splinter" d="M39 -35 59 -41 54 -36Z" fill="currentColor" stroke="none"/>
                        </g>
                    {/each}
                {/if}
            </svg>
        {:else if ['end','night','sunrise','ballots'].includes(cue.motion)}
            <div aria-hidden="true" class="corona" data-light={cue.motion}></div>
        {/if}
    {/key}
{/if}

<style>
    .apparition,.impact,.corona {position:absolute;pointer-events:none;}
    .apparition {inset:-9% 14% 43%; background:radial-gradient(ellipse closest-side,var(--tint),transparent 96%); mask-image:linear-gradient(black 67%,transparent);}
    .apparition :global(.role-art) {height:100%; background:none;}
    .apparition :global(.role-art img) {object-fit:cover; object-position:center var(--focus);}
    .apparition :global(.role-art)::after {display:none;}
    .impact,.corona {display:none; z-index:-1;}
    .impact {filter:drop-shadow(0 0 3px currentColor);}
    @container table (width < 900px) {
        .apparition {inset:-6% 0 0 auto; width:43%; z-index:3;}
    }
    @media(prefers-reduced-motion:no-preference) {
        .apparition {animation:assemble 1.6s cubic-bezier(.2,.7,.2,1) both;}
        .impact,.corona {display:block; clip-path:var(--mirror-clip); inset:0; width:100%; height:100%; color:#fff4c9; animation:flare .8s both;}
        .impact[data-impact=burst] {color:#ff3859; animation-duration:.9s;}
        .impact[data-impact=out] {color:#ffb1cb; animation-duration:1.1s;}
        .impact[data-impact=duel] {animation-duration:1.3s;}
        .crack {stroke-width:.75; stroke-dasharray:1; animation:trace .42s ease-out both;}
        .splinter {animation:scatter .8s ease-out both;}
        .blade {animation:cross 1.3s ease-out both;}
        .corona {background:radial-gradient(closest-side,transparent 44%,#b6ebff5c 76%,transparent 93%);animation:flare 1.6s both;}
        [data-light=night] {animation-direction:reverse;}
        [data-light=sunrise] {background:linear-gradient(130deg,transparent 30%,#ffe8b6aa 38%,transparent 43% 45%,#ffefbd66 46%,transparent 56%);background-size:230% 100%;animation:sunbeam 1.6s both;}
        [data-light=end] {background:radial-gradient(closest-side,#ffcdab99,transparent 95%); animation-duration:1.9s;}
        [data-light=ballots] {border:3px dotted #ffd4eb; animation-duration:1.2s;}
        @keyframes assemble {
            from {opacity:0;transform:scale(.85);clip-path:polygon(62% 0,65% 0,36% 100%,34% 100%);}
            44%,100% {opacity:1;transform:scale(1);clip-path:polygon(0 0,100% 0,100% 100%,0 100%);}
        }
        @keyframes flare {0% {opacity:0;transform:scale(.52);} 24%,54% {opacity:.9;} 100% {opacity:0;transform:scale(1.03);}}
        @keyframes trace {from {stroke-dashoffset:1;}}
        @keyframes scatter {to {transform:translate(20px,-26px) rotate(12deg);}}
        @keyframes cross {0%,12% {transform:translate(-105px,-60px);} 43% {transform:none;} 88%,100% {transform:translate(109px,65px);}}
        @keyframes sunbeam {from {background-position:120% 0;opacity:0;} 32% {opacity:1;} to {background-position:-120% 0;opacity:0;}}
    }
</style>

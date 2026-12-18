<script lang="ts">
    import type { Participant } from '../../protocol/messages';
    import type { RoleId } from '../../data/catalog';
    import { playerAvatarHref } from '../../data/game-art';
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
        <div class="orator" data-speaker={speaker.seat} aria-hidden="true">
            <svg viewBox="0 0 64 64"><use href={playerAvatarHref(speaker.user_id,speaker.avatar)}/></svg>
            <div><b>{String(speaker.seat).padStart(2,'0')} 席 <i></i><i></i><i></i><i></i></b><strong>{speaker.display_name}</strong></div>
        </div>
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
    .orator,.apparition,.impact,.corona {position:absolute;pointer-events:none;}
    .orator {left:18%; width:64%; top:21%; height:20%; padding:3px 6%; display:flex; align-items:center; gap:9px;
        background:linear-gradient(108deg,#bfdcd646 11%,transparent 11.5% 78%,#e5f1ef17 78.5%,transparent 89%),
            linear-gradient(96deg,#24383bc2,#1a2f37f2 48%,#243840d9 85%,transparent);
        border-top:1px solid var(--hairline); clip-path:polygon(5% 0,100% 0,92% 91%,21% 100%,0 88%); text-align:left;}
    .orator svg {height:90%; max-width:44%; aspect-ratio:1; flex:none; clip-path:var(--cut);}
    .orator div {min-width:0;line-height:1.16;}
    .orator b,.orator strong {display:block; white-space:nowrap; text-overflow:ellipsis; overflow:hidden;}
    .orator b {color:var(--accent); font:700 14px var(--latin);}
    .orator i {display:inline-block; background:currentColor; margin-left:2px; height:9px; width:2px; transform-origin:bottom;}
    .orator i:nth-child(2) {height:13px; animation-delay:-.55s;}
    .orator i:nth-child(3) {height:6px; animation-delay:-.2s;}
    .orator i:nth-child(4) {animation-delay:-.7s;}
    .apparition {inset:-9% 14% 43%; background:radial-gradient(ellipse closest-side,var(--tint),transparent 96%); mask-image:linear-gradient(black 67%,transparent);}
    .apparition :global(.role-art) {height:100%; background:none;}
    .apparition :global(.role-art img) {object-fit:cover; object-position:center var(--focus);}
    .apparition :global(.role-art)::after {display:none;}
    .impact,.corona {display:none; z-index:-1;}
    .impact {filter:drop-shadow(0 0 3px currentColor);}
    @container table (width < 900px) {
        .orator {left:auto; right:4%; top:23%; width:44%; padding:3px 8px; gap:5px; height:54%; max-width:230px;}
        .apparition {inset:-6% 0 0 auto; width:43%; z-index:3;}
    }
    /* In short windows the dial can be only 148px across. Reserve two full
       lines above the phase text and keep the avatar clear of the bevel. */
    @media(max-height:730px) {
        .orator {gap:5px;font-size:12px;}
        .orator svg {clip-path:polygon(20% 0,100% 0,100% 80%,80% 100%,0 100%,0 20%);}
        .orator b {font-size:11px;line-height:1.15;}
        .orator i:nth-child(2) {height:11px;}
        @container table (min-width:900px) {
            .orator {left:13%;width:74%;top:14%;height:max(36px,22%);padding:2px 5%;}
        }
        @container table (width < 900px) {
            .orator {top:19%;height:62%;}
        }
    }
    @media(prefers-reduced-motion:no-preference) {
        .orator {animation:focus .45s ease-out;}
        .orator i {animation:level .85s ease-in-out infinite alternate; animation-play-state:var(--motion-state,running);}
        .apparition {animation:assemble 1.6s cubic-bezier(.2,.7,.2,1) both;}
        .impact,.corona {display:block; inset:0; width:100%; height:100%; color:#fff4c9; animation:flare .8s both;}
        .impact[data-impact=burst] {color:#ff3859; animation-duration:.9s;}
        .impact[data-impact=out] {color:#ffb1cb; animation-duration:1.1s;}
        .impact[data-impact=duel] {animation-duration:1.3s;}
        .crack {stroke-width:.75; stroke-dasharray:1; animation:trace .42s ease-out both;}
        .splinter {animation:scatter .8s ease-out both;}
        .blade {animation:cross 1.3s ease-out both;}
        .corona {border-radius:50%; background:radial-gradient(closest-side,transparent 44%,#b6ebff5c 76%,transparent 93%);animation:flare 1.6s both;}
        [data-light=night] {animation-direction:reverse;}
        [data-light=sunrise] {background:linear-gradient(130deg,transparent 30%,#ffe8b6aa 38%,transparent 43% 45%,#ffefbd66 46%,transparent 56%);background-size:230% 100%;animation:sunbeam 1.6s both;clip-path:circle(39%);}
        [data-light=end] {background:radial-gradient(closest-side,#ffcdab99,transparent 95%); animation-duration:1.9s;}
        [data-light=ballots] {border:3px dotted #ffd4eb; animation-duration:1.2s;}
        @keyframes focus {from {transform:scale(.8) translateY(-16%);opacity:0;}}
        @keyframes level {to {transform:scaleY(.34);}}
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

<script lang="ts">
    import Caption from '../components/Caption.svelte';
    import type { Participant } from '../../protocol/messages';
    import { playerAvatarHref } from '../../data/game-art';

    let { speaker }: { speaker: Pick<Participant, 'seat' | 'user_id' | 'avatar' | 'display_name'> } = $props();
    const levels = [22, 50, 78, 100, 58, 73, 29];
</script>

<div class="orator" data-speaker={speaker.seat} aria-hidden="true">
    <svg class="portrait" viewBox="0 0 64 64"><use href={playerAvatarHref(speaker.user_id,speaker.avatar)}/></svg>
    <div class="signature">
        <b>{String(speaker.seat).padStart(2,'0')}<span><Caption id="seatUnit"/></span></b>
        <strong title={speaker.display_name}>{speaker.display_name}</strong>
        <span class="signal">
            {#each levels as level, index}
                <i style:height={level+'%'} style:animation-delay={index * -.17+'s'}></i>
            {/each}
        </span>
    </div>
</div>

<style>
    /* Let the glass overhang the dial without adding a track or changing the seat hit areas. */
    .orator {
        position:absolute; z-index:2; inset:0 -13px clamp(41%,140px,53%) max(-8%,-36px);
        margin-block:auto; height:min(44%,172px);
        container:speaker / size; pointer-events:none; user-select:none; white-space:nowrap;
    }
    .orator::before,.orator::after {
        content:''; position:absolute; inset:0; margin-block:auto; height:min(100cqh,30cqw); z-index:-1;
    }
    .orator::before {
        background:linear-gradient(108deg,#b2dae426 5%,#c9edf4a8 39%,#d5f6fa88 72%,#b9e7f02e);
        backdrop-filter:blur(2px);
        /* The frosted pane stays continuous under the separate shards in speaker.svg. */
        clip-path:polygon(13% 12%,98% 5%,86% 89%,1% 96%);
    }
    .orator::after {
        background:url('../../../assets/table/speaker.svg') center / 100% 100% no-repeat;
        filter:drop-shadow(0 2px 2px #164e622e);
    }
    .portrait {
        position:absolute; right:69.5%; top:0; width:min(23cqw,80cqh); height:100%;
        filter:drop-shadow(0 3px 2px #123b5045);
    }
    .signature {
        position:absolute; inset:0 13% 3% 32%; display:grid; align-items:center;
        grid-template-columns:16cqw minmax(0,1fr) 7.5cqw; gap:1.5cqw;
        color:var(--ink); text-align:left; text-shadow:0 1px 2px #f6ffffac;
    }
    b {
        font:italic 700 min(8cqw,32cqh)/1 Georgia,serif; color:var(--accent);
        letter-spacing:-.04em; font-variant-numeric:lining-nums tabular-nums;
    }
    b span {margin-left:.28em; font:700 clamp(10px,min(2.6cqw,13cqh),16px)/1 var(--title-font);}
    strong {
        overflow:hidden; text-overflow:ellipsis;
        font:800 min(6.7cqw,28cqh)/1.2 var(--title-font);
    }
    strong {overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
    .signal {
        justify-self:center; width:min(100%,35cqh); height:min(7.5cqw,31cqh);
        display:flex; align-items:center; justify-content:space-between;
        color:#f4ffff; filter:drop-shadow(0 1px 1.5px #124762aa);
    }
    i {width:10%; background:currentColor; transform:skewX(-9deg);}
    @container table (min-width:900px) {
        :global(.crowded) .orator {inset-inline:max(-8%,-26px) -5px;}
    }
    @container table (width < 900px) {
        .orator {inset:0 0 0 auto; width:66%; height:90%;}
    }
    @container speaker (width < 270px) {
        b span {display:none;}
        b {font-size:10cqw;}
        strong {font-size:max(14px,7cqw);}
        i:first-child,i:last-child {display:none;}
        i {width:13%;}
    }
    @media(prefers-reduced-motion:no-preference) {
        .orator {animation:cut-in .38s cubic-bezier(.18,.76,.24,1);}
        .portrait {animation:settle .42s ease-out;}
        i {animation:level .62s ease-in-out infinite alternate; animation-play-state:var(--motion-state,running);}
        @keyframes cut-in {
            from {opacity:0; clip-path:polygon(0 0,32% 0,0 100%,0 100%);}
            to {opacity:1; clip-path:polygon(0 0,132% 0,100% 100%,0 100%);}
        }
        @keyframes settle {from {transform:scale(.85) rotate(-8deg);}}
        @keyframes level {to {scale:1 .38;}}
    }
</style>

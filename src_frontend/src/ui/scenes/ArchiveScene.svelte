<script lang="ts">
    import ValleyScene from './ValleyScene.svelte';
    let { view }: {view:'lobby'|'gallery'|'replay'|'table'} = $props();
    const id = $props.id();
</script>

<div class="hall" data-view={view} aria-hidden="true">
    <div class="vista"><ValleyScene night/></div>
    <svg viewBox="0 0 1060 440" preserveAspectRatio="none">
        <defs>
            <linearGradient id="{id}-stone" x2=".12" y2="1">
                <stop stop-color="#070d18"/><stop offset=".58" stop-color="#26344b"/><stop offset="1" stop-color="#101725"/>
            </linearGradient>
            <linearGradient id="{id}-glass" x2=".18" y2="1">
                <stop stop-color="currentColor" stop-opacity=".36"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/>
            </linearGradient>
            <pattern id="{id}-dots" width="5" height="5" patternUnits="userSpaceOnUse">
                <circle cx="2" cy="2" r=".7" fill="#b7ddff"/>
            </pattern>
            <g id="{id}-arch">
                <path fill="url(#{id}-stone)" d="M-110 0H110V344H90V145Q90 60 0 12Q-90 60-90 145V344H-110Z"/>
                <g fill="none" stroke="#0f192b">
                    <path stroke-width="5" d="M-87 334V145Q-87 61 0 15Q87 61 87 145V334M-28 334V146Q-28 118 0 96Q28 118 28 146V334M-86 145Q-51 99-28 146M28 146Q55 99 87 145"/>
                    <path stroke-width="3" d="M0 96Q-44 66 0 32Q44 66 0 96ZM-86 181H86M-86 269H86M-55 335V126M55 335V126M-28 230 0 181 28 230 0 269Z"/>
                </g>
                <path d="M-92 335V145Q-92 61 0 10Q92 61 92 145V335M-81 183H81M-81 271H81M-103 28V320M103 28V320" fill="none" stroke="#b7d6ff" stroke-opacity=".46" stroke-width="1.4"/>
                <path d="M-110 136h27v6h-27zm220 0H83v6h27zM-110 309h27l5 19h-32zm220 0H83l-5 19h32z" fill="#111929" stroke="#8595a6"/>
                <path d="M-80 160 53 48 35 46-80 149ZM-79 185 68 63 76 88-78 224Z" fill="url(#{id}-dots)" opacity=".28"/>
            </g>
        </defs>
        {#each [90,310,530,750,970] as x}
            <use href="#{id}-arch" x={x}/>
        {/each}
        <path fill="url(#{id}-stone)" d="M0 328H1060V440H0Z"/>
        <path d="M0 328H1060M0 338H1060M0 357H1060M0 389H1060M0 421H1060M530 328V440M330 328 88 440M730 328 972 440M440 328 336 440M620 328 724 440M240 328 0 391M820 328 1060 391" fill="none" stroke="#8199b5" stroke-width="1" opacity=".52"/>
        <g fill="url(#{id}-glass)">
            <path d="M226 331H397L145 440H0ZM441 331H615L663 440H357ZM664 331H833L1060 440H848Z"/>
            <path class="light" d="M557 0 723 0 356 420 163 440ZM529 0 190 360 141 360ZM687 0H774L499 440H302Z"/>
        </g>
        <g fill="currentColor" opacity=".68">
            <path d="M639 382 672 371 652 386ZM803 360 819 348 812 359ZM837 368 858 355 876 362ZM375 403 392 383 411 392ZM432 379 438 367 444 378Z"/>
            <path d="M574 331H665L583 334ZM463 346H531L482 349ZM198 377H312L229 379ZM760 397H819L812 398Z"/>
            <g class="dust">
                {#each Array(28) as _,i}
                    <circle cx={i*151%1050} cy={43+i*i*19%282} r={i%5===0?2:1}/>
                {/each}
            </g>
        </g>
    </svg>
</div>

<style>
    .hall {
        position:absolute; inset:0; z-index:-2; overflow:hidden; pointer-events:none;
        background:#121e31; color:var(--tint,#abcfea);
    }
    .hall > svg,.vista {position:absolute; inset:0; width:100%; height:100%;}
    .vista {inset:0 0 24%; height:auto; container-type:size;}
    /* Keep the spire and ledge in view on short, panoramic banners. Anchor to x=698 in the 1060-unit drawing. */
    .vista > :global(.valley) {
        width:min(100%,286cqh); left:65.85%; translate:-65.85%;
        mask-image:linear-gradient(90deg,transparent,#000 18% 88%,transparent);
    }
    .hall::after {content:'';position:absolute;inset:0;background:linear-gradient(112deg,#050d1af5,#0e162462 42%,transparent 75%,#1518297d);}
    .hall[data-view=gallery] {width:110%;left:-23%;opacity:.56;}
    .hall[data-view=gallery]::after {background:linear-gradient(130deg,#0a1427ac,transparent 72%),color-mix(in srgb,currentColor 11%,transparent);}
    .hall[data-view=replay] {width:120%;left:-12%;}
    .hall[data-view=lobby] > svg,.hall[data-view=lobby] .vista {width:80%;left:20%;}
    @media(max-aspect-ratio:1/1) {
        .hall[data-view=lobby],.hall[data-view=replay],.hall[data-view=gallery] {width:184%;left:-54%;}
    }
    @media(prefers-reduced-motion:no-preference) {
        .dust {animation:spark 12s ease-in-out infinite alternate;animation-play-state:var(--motion-state,running);}
        .light {animation:angle 18s ease-in-out infinite alternate;animation-play-state:var(--motion-state,running);}
        @keyframes spark {to {translate:12px -22px;opacity:.38;}}
        @keyframes angle {to {transform:skewX(4deg);opacity:.45;}}
    }
</style>

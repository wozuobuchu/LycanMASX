<script lang="ts">
    import { onMount } from 'svelte';
    import wolf from '../../../assets/roles/wolf_beauty.png?w=640&format=webp&quality=82';
    import mirror from '../../../assets/roles/mirror_maiden.png?w=640&format=webp&quality=82';
    import smallWolf from '../../../assets/roles/wolf_beauty.png?w=384&format=webp&quality=82';
    import smallMirror from '../../../assets/roles/mirror_maiden.png?w=384&format=webp&quality=82';
    import largeWolf from '../../../assets/roles/wolf_beauty.png?w=1024&format=webp&quality=90';
    import largeMirror from '../../../assets/roles/mirror_maiden.png?w=1024&format=webp&quality=90';
    import originalWolf from '../../../assets/roles/wolf_beauty.png?url&no-inline';
    import originalMirror from '../../../assets/roles/mirror_maiden.png?url&no-inline';
    import ShardParticles from './ShardParticles.svelte';

    let { entering, covered }: { entering: boolean; covered: boolean } = $props();
    let visible = $state(!document.hidden);
    const uid = $props.id();
    const narrow = matchMedia('(max-width: 700px)');
    const motion = matchMedia('(prefers-reduced-motion: no-preference) and (hover: hover)');
    let compact = $state(narrow.matches);
    const wide = matchMedia('(min-width: 1680px), (min-width: 960px) and (min-resolution: 1.5dppx)');
    let highDensity = $state(wide.matches);
    let ready = $state(false), wolfReady = $state(false), mirrorReady = $state(false);
    let wolfFallback = $state(false), mirrorFallback = $state(false);
    let stage: HTMLDivElement;

    // Keep both initial textures on screen until both large replacements have decoded.
    $effect(() => {
        if (entering || covered || !visible || !highDensity || ready || !wolfReady || !mirrorReady || wolfFallback || mirrorFallback) return;
        let active = true;
        function enhance() {
            if (document.hidden) return;
            const upgrades = [largeWolf, largeMirror].map(url => {
                const img = new Image();
                img.fetchPriority = 'low';
                img.src = url;
                return img.decode();
            });
            Promise.all(upgrades).then(() => { if (active) ready = true; }, () => {});
        }
        const idle = window.requestIdleCallback?.(enhance, {timeout:1800});
        const timer = idle === undefined ? window.setTimeout(enhance, 360) : undefined;
        return () => {
            active = false;
            if (idle !== undefined) window.cancelIdleCallback(idle);
            window.clearTimeout(timer);
        };
    });

    onMount(() => {
        let frame = 0;
        function resize() { compact = narrow.matches; highDensity = wide.matches; }
        function track(event: PointerEvent) {
            if (entering || compact || !motion.matches || document.hidden || frame || event.pointerType !== 'mouse') return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                stage.style.setProperty('--pan-x', (event.clientX / innerWidth - .5) * 15 + 'px');
                stage.style.setProperty('--pan-y', (event.clientY / innerHeight - .5) * 10 + 'px');
            });
        }
        narrow.addEventListener('change', resize);
        wide.addEventListener('change', resize);
        window.addEventListener('pointermove', track, {passive:true});
        return () => {
            cancelAnimationFrame(frame);
            narrow.removeEventListener('change', resize);
            wide.removeEventListener('change', resize);
            window.removeEventListener('pointermove', track);
        };
    });
</script>
<svelte:document onvisibilitychange={() => visible = !document.hidden}/>
<div class="mirror" class:entering aria-hidden="true" bind:this={stage}>
    <div class="glass">
      <svg viewBox="0 0 1200 620" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
        <defs>
          <linearGradient id="{uid}-night" x2=".95" y2=".23"><stop stop-color="#2a0d1c"/><stop offset=".28" stop-color="#8b2446"/><stop offset=".47" stop-color="#0b1020"/><stop offset=".62" stop-color="#0b1b2b"/><stop offset=".84" stop-color="#216584"/><stop offset="1" stop-color="#051127"/></linearGradient>
          <linearGradient id="{uid}-shade" x2=".02" y2="1"><stop stop-color="#050a15" stop-opacity=".25"/><stop offset=".22" stop-color="#050919" stop-opacity="0"/><stop offset=".51" stop-color="#060919" stop-opacity=".1"/><stop offset=".88" stop-color="#050b16" stop-opacity=".87"/><stop offset="1" stop-color="#060c18"/></linearGradient>
          <linearGradient id="{uid}-cold" x2="1" y2=".5"><stop stop-color="#10182c"/><stop offset=".48" stop-color="#162030"/><stop offset=".55" stop-color="#567693"/><stop offset=".57" stop-color="#143047"/><stop offset="1" stop-color="#080e1e"/></linearGradient>
          <linearGradient id="{uid}-metal" x2=".4" y2="1"><stop stop-color="#e5ffff" stop-opacity=".94"/><stop offset=".16" stop-color="#7d99bc" stop-opacity=".17"/><stop offset=".45" stop-color="#123658" stop-opacity=".2"/><stop offset=".78" stop-color="#ffdbef" stop-opacity=".68"/><stop offset="1" stop-color="#84edff" stop-opacity=".93"/></linearGradient>
          <linearGradient id="{uid}-line" x1="0" x2="1" y1=".98" y2=".05"><stop stop-color="#ef1744"/><stop offset=".32" stop-color="#ff93a6"/><stop offset=".51" stop-color="#eefcff" stop-opacity=".3"/><stop offset=".72" stop-color="#62eefb"/><stop offset="1" stop-color="#c5e6ff" stop-opacity=".08"/></linearGradient>
          <radialGradient id="{uid}-red"><stop stop-color="#ff2454" stop-opacity=".86"/><stop offset="1" stop-color="#fa0b34" stop-opacity="0"/></radialGradient>
          <radialGradient id="{uid}-blue"><stop stop-color="#63daff"/><stop offset="1" stop-color="#19acff" stop-opacity="0"/></radialGradient>
          <radialGradient id="{uid}-fade"><stop offset=".58" stop-color="#020610" stop-opacity="0"/><stop offset="1" stop-color="#020610" stop-opacity=".59"/></radialGradient>
          <pattern id="{uid}-dots" width="7" height="7" patternUnits="userSpaceOnUse"><circle cx="2" cy="2" r="1" fill="#deebff" opacity=".36"/></pattern>
          <pattern id="{uid}-grid" width="166" height="144" patternUnits="userSpaceOnUse"><path d="M0 0H166L83 144Z" fill="none" stroke="#bddbff" opacity=".21" stroke-width=".8"/></pattern>
          <image id="{uid}-wolf" x="-91" y="-38" width="656" height="984" href={wolfFallback ? originalWolf : compact ? smallWolf : ready && highDensity ? largeWolf : wolf}
              onload={() => wolfReady = true} onerror={() => wolfFallback = true}/>
          <image id="{uid}-girl" x="626" y="-51" width="663" height="994.5" href={mirrorFallback ? originalMirror : compact ? smallMirror : ready && highDensity ? largeMirror : mirror}
              onload={() => mirrorReady = true} onerror={() => mirrorFallback = true}/>
          <g id="{uid}-cast"><rect width="1200" height="620" fill="url(#{uid}-night)"/><use href="#{uid}-wolf"/><use href="#{uid}-girl"/></g>
          <clipPath id="{uid}-a"><path d="M0 0H197L60 140 0 278Z"/></clipPath>
          <clipPath id="{uid}-b"><path d="M0 341L308 255 133 367 0 513Z"/></clipPath>
          <clipPath id="{uid}-c"><path d="M435 0H576L394 180 347 273Z"/></clipPath>
          <clipPath id="{uid}-d"><path d="M559 0H735L540 235 579 105Z"/></clipPath>
          <clipPath id="{uid}-e"><path d="M0 530L321 331 205 554 0 607Z"/></clipPath>
          <clipPath id="{uid}-f"><path d="M1200 0H1093L1142 98 1200 122Z"/></clipPath>
          <clipPath id="{uid}-g"><path d="M1200 271L1041 262 1123 315 1200 434Z"/></clipPath>
          <clipPath id="{uid}-h"><path d="M652 276L876 19 820 184Z"/></clipPath>
          <clipPath id="{uid}-i"><path d="M808 310L1200 506 1200 620 1112 620Z"/></clipPath>
          <clipPath id="{uid}-j"><path d="M59 391L196 256 128 375Z"/></clipPath>
          <clipPath id="{uid}-k"><path d="M877 390L1013 289 989 358Z"/></clipPath>
          <g id="{uid}-spray" fill="currentColor"><path d="m0 10 31-10-17 15zM55 18l8-14 16 22zM27 36l14-3-4 16zM100 6l26 14-14 5zM133 32l16-7 13 17zM184 34l9 1-12 6zM25 62l5 2-1 7zM84 42l8-1-2 8zM170 6l6 8-7-1zM219 35l14-12-5 11zM243 54l-9-5 2 13zM108 53l7 3-11 7z"/></g>
          <path id="{uid}-glint" d="M-86 0L-5-1.5 0-14 4-1.5 86 0 4 1 0 14-3 1Z" fill="#f3ffff"/>
        </defs>
        <use href="#{uid}-cast"/>
        <g class="shards">
          <g class="facet" clip-path="url(#{uid}-a)"><use href="#{uid}-cast" transform="translate(-43 31) rotate(-9 100 90)" opacity=".65"/></g>
          <g class="facet" clip-path="url(#{uid}-b)"><use href="#{uid}-cast" transform="translate(23 -67) rotate(8 100 330)"/><path fill="#370728" opacity=".41" d="M0 210H350V525H0Z"/></g>
          <g class="facet" clip-path="url(#{uid}-c)"><use href="#{uid}-cast" transform="translate(113 -43) rotate(10 400 80)"/><path fill="#33011b" opacity=".51" d="M320 0H590V295H320Z"/></g>
          <g class="facet" clip-path="url(#{uid}-d)"><use href="#{uid}-cast" transform="translate(307 -108)"/><path fill="#3a0b2b" opacity=".7" d="M500 0H745V260H500Z"/></g>
          <g class="facet" clip-path="url(#{uid}-e)"><use href="#{uid}-cast" transform="rotate(-12 300 330) translate(49 128)"/></g>
          <g class="facet" clip-path="url(#{uid}-f)"><use href="#{uid}-cast" transform="translate(100 15)"/></g>
          <g class="facet" clip-path="url(#{uid}-g)"><use href="#{uid}-cast" transform="translate(-60 -47)"/><path fill="#002c55" opacity=".39" d="M990 240H1200V450H990Z"/></g>
          <g class="facet" clip-path="url(#{uid}-h)"><use href="#{uid}-cast" transform="translate(-205 -54) rotate(9 820 160)"/><path fill="#041735" opacity=".48" d="M620 0H880V290H620Z"/></g>
          <g class="facet" clip-path="url(#{uid}-i)"><use href="#{uid}-cast" transform="rotate(10 875 324) translate(25 95)"/></g>
        </g>
        <g style="mix-blend-mode:screen"><ellipse cx="425" cy="257" rx="289" ry="352" fill="url(#{uid}-red)" opacity=".66"/><ellipse cx="834" cy="213" rx="280" ry="344" fill="url(#{uid}-blue)" opacity=".48"/></g>
        <path d="M532-4H869L729 244 965 620H241L473 232Z" fill="#090d1c" opacity=".94"/>
        <path d="M507-1L384 344 671 57 586 0ZM917-2H666L472 287 679 444Z" fill="#080b17"/>
        <path d="M445 58H800L726 359H428Z" fill="url(#{uid}-grid)"/>
        <g class="shards">
          <path d="M354 416L544 82 512 231ZM513 135L651-9H709L476 257Z" fill="#381329"/>
          <path d="M616 241L881-13 792 130 833 126Z" fill="url(#{uid}-cold)"/>
          <path d="M676 216L799 118 769 191ZM724 266L880 154 765 292Z" fill="#425f83" opacity=".45"/>
          <path d="M-5 526L320 333 0 586ZM0 341L262 260 159 306ZM360 270L524-9 566-2ZM843 314L1200 474V516ZM947-10L685 210 909-7ZM1123 315L1200 404V435Z" fill="#06091a"/>
          <path d="M0 218L193-2H224ZM319 339L145 465 209 447ZM431 439L520 242 480 530ZM849 127L844 89 986 0ZM1200 230L1085 269 1200 259Z" fill="url(#{uid}-metal)" opacity=".8"/>
          <g class="facet" clip-path="url(#{uid}-j)"><use href="#{uid}-cast" transform="translate(-162 155)"/></g>
          <g class="facet" clip-path="url(#{uid}-k)"><use href="#{uid}-cast" transform="translate(-82 151)"/></g>
          <path d="M-7 349L165 280 33 346ZM350 268L562-2 445 170ZM128 375L196 256 133 373ZM1041 262L1200 263V275ZM852 177L700 270 777 218Z" fill="url(#{uid}-line)"/>
        </g>
        <g class="ly-glow">
          <path d="M0 278L60 140 197 0M0 341L308 255 133 367 0 513M0 530L321 331 205 554 0 607M435 0L347 273 394 180 576 0M575 0L513 135 652 0M514 231L448 260 378 407M400 360L489 317 360 480 472 416M844 0L727 110 652 276 820 184 876 19M1200 0H1093L1142 98 1200 122M1200 271L1041 262 1123 315 1200 434M808 310L1200 506M811 313L1112 620M877 390L1013 289 989 358ZM59 391L196 256 128 375Z" fill="none" stroke="url(#{uid}-metal)" stroke-width="1.65"/>
          <path d="M354 416L544 82 512 231ZM476 257L709-9M616 241L881-13 792 130 833 126ZM725 266L880 154 765 292ZM0 526L320 333M769 191L799 118 676 216M839 312L1200 471" fill="none" stroke="url(#{uid}-line)" stroke-width="2"/>
          <path d="M565 0L616 110 763 0M500 165L616 110 575 236 737 58 616 110 660 0M718 0L620 110" fill="none" stroke="#a5d3ee" stroke-width="1.15" opacity=".59"/>
          <path fill="url(#{uid}-dots)" d="M0 0H197L0 253ZM1200 620V320L914 620ZM811 311L1200 474V516Z"/>
          <use class="spray" href="#{uid}-spray" transform="translate(35 434) rotate(-21) scale(1.3)" color="#fa2451"/>
          <use class="spray" href="#{uid}-spray" transform="translate(300 91) rotate(-13) scale(.55)" color="#d81645"/>
          <use class="spray" href="#{uid}-spray" transform="translate(1170 415) scale(-1 1) rotate(-16)" color="#7ceeff"/>
          <use class="spray" href="#{uid}-spray" transform="translate(1050 298) rotate(16) scale(.62)" color="#ee204a"/>
          <use class="spray" href="#{uid}-spray" transform="translate(155 240) rotate(-13) scale(.52)" color="#320820"/>
        </g>
        <rect width="1200" height="620" fill="url(#{uid}-fade)"/>
        <rect width="1200" height="620" fill="url(#{uid}-shade)"/>
        <g class="flare" style="mix-blend-mode:screen">
          <ellipse cx="354" cy="299" rx="222" ry="80" fill="url(#{uid}-red)"/>
          <ellipse cx="844" cy="283" rx="234" ry="90" fill="url(#{uid}-blue)" opacity=".78"/>
          <use href="#{uid}-glint" transform="translate(354 299) rotate(-16) scale(.91 .72)"/>
          <use href="#{uid}-glint" transform="translate(844 283) rotate(11) scale(.76 .62)"/>
          <use href="#{uid}-glint" transform="translate(616 110) rotate(-21) scale(.43 .48)"/>
          <path d="M-5 443L361 294 174 384 273 371 64 478 123 412ZM1201 493L828 284 1086 456 1010 440 1224 588Z" fill="none" stroke="url(#{uid}-line)" stroke-width="3"/>
          <path d="M0 398L232 343 182 366ZM285 445L323 412 317 441ZM38 521L177 475 121 529ZM339 66L369 40 371 56Z" fill="#da1045"/>
          <path d="M1100 402L1187 426 1158 452ZM972 488L921 447 987 466ZM1005 62L1081 26 1060 63Z" fill="url(#{uid}-metal)" stroke="#92edff"/>
        </g>
      </svg>
    </div>
    <ShardParticles/>
</div>

<style>
    .mirror { position:absolute; inset:0; overflow:hidden; pointer-events:none; background:#050b10; }
    .glass { position:absolute; inset:-10px; }
    svg { display:block; width:100%; height:100%; }
    .mirror .glass { max-height:55vw; mask-image:linear-gradient(#000 86%,transparent); min-height:39vw; }
    .mirror::after {
        content:''; position:absolute; inset:0;
        background:linear-gradient(180deg,#03071244,transparent 18%,transparent 54%,#050b10a1 92%,#050b10);
    }
    @media(max-aspect-ratio:7/5) {
        .mirror .glass { inset:0 -2% auto; height:55vw; mask-image:linear-gradient(#000 78%,transparent); }
        .mirror { background:radial-gradient(ellipse at 9% 36%,#40132978,transparent 55%),radial-gradient(ellipse at 87% 40%,#11345599,transparent 55%),#050b10; }
    }
    @media(max-aspect-ratio:4/5) {
        .mirror .glass { inset:max(54px,8%) -1% auto; height:53vw; max-height:none; mask-image:linear-gradient(transparent,#000 12%,#000 80%,transparent); }
    }
    @media(prefers-reduced-motion:no-preference) {
        .mirror svg {
            translate:var(--pan-x,0) var(--pan-y,0);
            transition:translate .6s ease-out,scale .62s ease;
        }
        .mirror.entering svg { scale:1.12; translate:0 0; }
        .shards, .flare { transition:translate .7s ease-out; translate:calc(-1.7 * var(--pan-x,0px)) calc(-1.6 * var(--pan-y,0px)); }
        .flare { animation:shine 5s ease-in-out infinite alternate; animation-play-state:var(--motion-state,running); }
        .entering .shards { animation:separate .64s ease-out forwards; transform-origin:50% 46%; }
        .spray { animation:shimmer 6s ease-in-out infinite alternate; animation-play-state:var(--motion-state,running); }
        .spray:nth-child(odd) { animation-delay:-4s; }
    }
    @keyframes separate { to { scale:1.55; opacity:0; } }
    @keyframes shine { from { opacity:.57; } to { opacity:1; } }
    @keyframes shimmer { to { translate:4px -7px; } }
</style>

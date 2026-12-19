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
    let pan: HTMLDivElement;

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
        // On a quick reversal, cached upgrades could otherwise replace both
        // textures while their reflections are still returning.
        function upgrade() {
            const fade = pan.querySelector('.shards')?.getAnimations()
                .find(animation => animation instanceof CSSTransition && animation.transitionProperty === 'opacity');
            if (fade) void fade.finished.then(() => { if (active) enhance(); }, () => {});
            else enhance();
        }
        const idle = window.requestIdleCallback?.(upgrade, {timeout:1800});
        const timer = idle === undefined ? window.setTimeout(upgrade, 360) : undefined;
        return () => {
            active = false;
            if (idle !== undefined) window.cancelIdleCallback(idle);
            window.clearTimeout(timer);
        };
    });

    onMount(() => {
        const reflections = pan.querySelectorAll<SVGGElement>('.shards, .facets, .flare');
        let frame = 0, x = 0, y = 0;
        function resize() {
            compact = narrow.matches;
            highDensity = wide.matches;
            if (compact || !motion.matches) {
                cancelAnimationFrame(frame);
                frame = 0;
                pan.style.translate = '';
                for (const layer of reflections) layer.style.translate = '';
            }
        }
        function track(event: PointerEvent) {
            if (covered || compact || !motion.matches || document.hidden || event.pointerType !== 'mouse') return;
            // Retain the latest sample, even when multiple pointer events share one frame.
            x = event.clientX; y = event.clientY;
            if (frame) return;
            frame = requestAnimationFrame(() => {
                frame = 0;
                if (covered || compact || !motion.matches || document.hidden) return;
                // Inherited CSS variables invalidate the SVG paint cache in Edge, including the glints.
                const dx = (x / innerWidth - .5) * 15, dy = (y / innerHeight - .5) * 10;
                pan.style.translate = `${dx}px ${dy}px`;
                const reflection = `${-1.7 * dx}px ${-1.6 * dy}px`;
                for (const layer of reflections) layer.style.translate = reflection;
            });
        }
        narrow.addEventListener('change', resize);
        wide.addEventListener('change', resize);
        motion.addEventListener('change', resize);
        window.addEventListener('pointermove', track, {passive:true});
        return () => {
            cancelAnimationFrame(frame);
            narrow.removeEventListener('change', resize);
            wide.removeEventListener('change', resize);
            motion.removeEventListener('change', resize);
            window.removeEventListener('pointermove', track);
        };
    });
</script>
<svelte:document onvisibilitychange={() => visible = !document.hidden}/>
<div class="mirror" class:entering class:covered aria-hidden="true">
    <div class="glass"><div class="pan" bind:this={pan}>
      <svg class="mirror-motion" viewBox="0 0 1200 620" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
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
          <!-- Only the bangs above the brows may be reflected. No facet ever samples the full cast. -->
          <clipPath id="{uid}-fringe"><path d="M88 0H369L341 78H78ZM857 0H1116L1100 88H874Z"/></clipPath>
          <g id="{uid}-silk" clip-path="url(#{uid}-fringe)"><use href="#{uid}-wolf"/><use href="#{uid}-girl"/></g>
          <clipPath id="{uid}-left"><path d="M0 341L308 255 133 367 0 513ZM59 391L196 256 128 375Z"/></clipPath>
          <clipPath id="{uid}-right"><path d="M1200 271L1041 262 1123 315 1200 434ZM877 390L1013 289 989 358Z"/></clipPath>
          <linearGradient id="{uid}-wine" x2=".33" y2=".95">
            <stop stop-color="#ff94ab" stop-opacity=".27"/><stop offset=".42" stop-color="#361129" stop-opacity=".66"/>
            <stop offset=".92" stop-color="#8e0e37" stop-opacity=".6"/><stop offset="1" stop-color="#f65478"/>
          </linearGradient>
          <g id="{uid}-spray" fill="currentColor"><path d="m0 10 31-10-17 15zM55 18l8-14 16 22zM27 36l14-3-4 16zM100 6l26 14-14 5zM133 32l16-7 13 17zM184 34l9 1-12 6zM25 62l5 2-1 7zM84 42l8-1-2 8zM170 6l6 8-7-1zM219 35l14-12-5 11zM243 54l-9-5 2 13zM108 53l7 3-11 7z"/></g>
          <path id="{uid}-glint" d="M-86 0L-5-1.5 0-14 4-1.5 86 0 4 1 0 14-3 1Z" fill="#f3ffff"/>
        </defs>
        <use class="portrait-layer" href="#{uid}-cast"/>
        <g class="facets">
          <path fill="url(#{uid}-wine)" d="M0 0H197L60 140 0 278ZM0 341L308 255 133 367 0 513ZM435 0H576L394 180 347 273ZM0 530L321 331 205 554 0 607Z"/>
          <path fill="url(#{uid}-cold)" opacity=".63" d="M1200 0H1093L1142 98 1200 122ZM1200 271L1041 262 1123 315 1200 434ZM652 276L876 19 820 184ZM808 310L1200 506V620H1112Z"/>
          <g clip-path="url(#{uid}-left)" opacity=".48">
            <use href="#{uid}-silk" transform="translate(-179 392) rotate(-22) scale(1.4 1.65)"/>
          </g>
          <g clip-path="url(#{uid}-right)" opacity=".46">
            <use href="#{uid}-silk" transform="translate(110 19) rotate(14)"/>
          </g>
          <path class="facet" fill="url(#{uid}-metal)" d="M14 429L201 336 69 420ZM420 48L539 -5 374 229ZM1200 180L1142 98 1200 122ZM1088 438L1200 490V540Z"/>
        </g>
        <g opacity=".38"><ellipse cx="425" cy="257" rx="289" ry="352" fill="url(#{uid}-red)" opacity=".66"/><ellipse cx="834" cy="213" rx="280" ry="344" fill="url(#{uid}-blue)" opacity=".48"/></g>
        <path d="M532-4H869L729 244 965 620H241L473 232Z" fill="#090d1c" opacity=".94"/>
        <path d="M507-1L384 344 671 57 586 0ZM917-2H666L472 287 679 444Z" fill="#080b17"/>
        <path d="M445 58H800L726 359H428Z" class="mesh" fill="url(#{uid}-grid)"/>
        <g class="facets">
          <path d="M354 416L544 82 512 231ZM513 135L651-9H709L476 257Z" fill="#381329"/>
          <path d="M616 241L881-13 792 130 833 126Z" fill="url(#{uid}-cold)"/>
          <path d="M676 216L799 118 769 191ZM724 266L880 154 765 292Z" fill="#425f83" opacity=".45"/>
          <path d="M-5 526L320 333 0 586ZM0 341L262 260 159 306ZM360 270L524-9 566-2ZM843 314L1200 474V516ZM947-10L685 210 909-7ZM1123 315L1200 404V435Z" fill="#06091a"/>
          <path d="M0 218L193-2H224ZM319 339L145 465 209 447ZM431 439L520 242 480 530ZM849 127L844 89 986 0ZM1200 230L1085 269 1200 259Z" fill="url(#{uid}-metal)" opacity=".8"/>
          <path class="facet" d="M59 391L196 256 128 375ZM877 390L1013 289 989 358Z" fill="url(#{uid}-metal)" opacity=".65"/>
          <path d="M-7 349L165 280 33 346ZM350 268L562-2 445 170ZM128 375L196 256 133 373ZM1041 262L1200 263V275ZM852 177L700 270 777 218Z" fill="url(#{uid}-line)"/>
        </g>
        <g class="ly-glow shards">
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
        <g class="shards"><path class="chase" d="M0 513L133 367 308 255M354 416L544 82 512 231M652 276L876 19 820 184M1200 434L1123 315 1041 262" fill="none" stroke="#fff6f6" stroke-width="2.2" pathLength="1" opacity="0"/></g>
        <rect width="1200" height="620" fill="url(#{uid}-fade)"/>
        <rect width="1200" height="620" fill="url(#{uid}-shade)"/>
        <g class="flare"><g class="glints">
          <ellipse cx="354" cy="299" rx="222" ry="80" fill="url(#{uid}-red)"/>
          <ellipse cx="844" cy="283" rx="234" ry="90" fill="url(#{uid}-blue)" opacity=".78"/>
          <use href="#{uid}-glint" transform="translate(354 299) rotate(-16) scale(.91 .72)"/>
          <use href="#{uid}-glint" transform="translate(844 283) rotate(11) scale(.76 .62)"/>
          <use href="#{uid}-glint" transform="translate(616 110) rotate(-21) scale(.43 .48)"/>
          <path d="M-5 443L361 294 174 384 273 371 64 478 123 412ZM1201 493L828 284 1086 456 1010 440 1224 588Z" fill="none" stroke="url(#{uid}-line)" stroke-width="3"/>
          <path d="M0 398L232 343 182 366ZM285 445L323 412 317 441ZM38 521L177 475 121 529ZM339 66L369 40 371 56Z" fill="#da1045"/>
          <path d="M1100 402L1187 426 1158 452ZM972 488L921 447 987 466ZM1005 62L1081 26 1060 63Z" fill="url(#{uid}-metal)" stroke="#92edff"/>
        </g></g>
      </svg>
    </div></div>
    <ShardParticles/>
</div>

<style>
    .mirror { position:absolute; inset:0; overflow:hidden; pointer-events:none; background:#050b10; isolation:isolate; contain:paint; }
    .covered { --motion-state:paused; }
    .glass { position:absolute; inset:-10px; }
    .pan {width:100%;height:100%;}
    svg { display:block; width:100%; height:100%; }
    .mirror .glass { max-height:55vw; min-height:39vw; overflow:hidden; }
    .glass::after { content:''; position:absolute; inset:86% 0 0; background:linear-gradient(transparent,#050b10); }
    .mirror::after {
        content:''; position:absolute; inset:0;
        background:linear-gradient(180deg,#03071244,transparent 18%,transparent 54%,#050b10a1 92%,#050b10);
    }
    @media(max-aspect-ratio:7/5) {
        .glass::after {display:none;}
        .mirror .glass { inset:0 -2% auto; height:55vw; mask-image:linear-gradient(#000 78%,transparent); }
        .mirror { background:radial-gradient(ellipse at 9% 36%,#40132978,transparent 55%),radial-gradient(ellipse at 87% 40%,#11345599,transparent 55%),#050b10; }
    }
    @media(max-aspect-ratio:4/5) {
        .mirror .glass { inset:max(54px,8%) -1% auto; height:53vw; max-height:none; mask-image:linear-gradient(transparent,#000 12%,#000 80%,transparent); }
    }
    @media(prefers-reduced-motion:no-preference) {
        /* Keep the same composited layers from the first pointer move through both fades. */
        .pan {will-change:translate;}
        .shards,.facets,.flare {
            transition:opacity 620ms cubic-bezier(.32,0,.18,1);
            will-change:transform,opacity;
        }
        .entering :is(.shards,.facets,.flare) {transition-duration:680ms;}
        .entering .facets {opacity:.68;}
        .entering .shards {opacity:0;}
        .entering .flare {opacity:.42;}
        .mesh {animation:mesh 14s ease-in-out infinite alternate;}
        .glints { animation:shine 5s ease-in-out infinite alternate; }
        .spray { animation:shimmer 6s ease-in-out infinite alternate; }
        .spray:nth-child(odd) { animation-delay:-4s; }
        .facet {transform-box:fill-box; transform-origin:center; animation:drift 8s ease-in-out infinite alternate;}
        .facet:last-child {animation-duration:11s; animation-delay:-4s;}
        .chase { stroke-dasharray:.035 1; animation:trace 8.4s ease-in-out infinite; }
        .portrait-layer {animation:float 12s ease-in-out infinite alternate;}
        .mirror-motion * {animation-play-state:var(--motion-state,running) !important;}
    }
    @media(prefers-reduced-motion:no-preference) and (min-width:701px) {
        .portrait-layer,.facet,.spray {will-change:transform;}
    }
    @media(max-width:700px) {
        .facet, .portrait-layer {animation:none;}
    }
    @keyframes trace {0%,64% {stroke-dashoffset:.04;opacity:0} 72%,90% {opacity:.9} 100% {stroke-dashoffset:-1;opacity:0}}
    @keyframes mesh {to {translate:12px 9px;opacity:.35;}}
    @keyframes float {to {translate:0 -3px;}}
    @keyframes drift { to { translate:5px -8px; rotate:1.1deg; } }
    @keyframes shine { from { opacity:.57; } to { opacity:1; } }
    @keyframes shimmer { to { translate:4px -7px; } }
</style>

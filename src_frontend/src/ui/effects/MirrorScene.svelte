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
    import MirrorDust from './MirrorDust.svelte';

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
    let pan: SVGGElement;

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
    <div class="glass">
      <svg class="mirror-motion" viewBox="0 0 1000 660" preserveAspectRatio="xMidYMin slice" aria-hidden="true">
        <defs>
          <linearGradient id="{uid}-sky" x1=".03" y1=".28" x2=".91" y2=".06">
            <stop stop-color="#412835"/><stop offset=".31" stop-color="#753a4a"/>
            <stop offset=".52" stop-color="#392535"/><stop offset=".68" stop-color="#547179"/>
            <stop offset=".88" stop-color="#e1efea"/><stop offset="1" stop-color="#98b7bf"/>
          </linearGradient>
          <radialGradient id="{uid}-rose">
            <stop stop-color="#ffded6"/><stop offset=".31" stop-color="#ff9b9e" stop-opacity=".86"/>
            <stop offset=".64" stop-color="#ea5877" stop-opacity=".46"/><stop offset="1" stop-color="#ca375b" stop-opacity="0"/>
          </radialGradient>
          <radialGradient id="{uid}-day">
            <stop stop-color="#fffef4"/><stop offset=".44" stop-color="#f6fff9" stop-opacity=".93"/>
            <stop offset="1" stop-color="#bbf6fa" stop-opacity="0"/>
          </radialGradient>
          <linearGradient id="{uid}-tint" x2="1" y2=".08">
            <stop stop-color="#822c4b" stop-opacity=".46"/><stop offset=".18" stop-color="#ffcfca" stop-opacity=".18"/>
            <stop offset=".33" stop-color="#ffd1c3" stop-opacity=".1"/><stop offset=".52" stop-color="#254555" stop-opacity=".32"/>
            <stop offset=".73" stop-color="#daefe9" stop-opacity=".1"/><stop offset=".91" stop-color="#9ddad9" stop-opacity=".29"/>
            <stop offset="1" stop-color="#e1fffa" stop-opacity=".66"/>
          </linearGradient>
          <linearGradient id="{uid}-water" x2=".04" y2="1">
            <stop stop-color="#283244" stop-opacity=".16"/><stop offset=".23" stop-color="#fff" stop-opacity="0"/>
            <stop offset=".42" stop-color="#b4ecf6" stop-opacity="0"/><stop offset=".65" stop-color="#598690" stop-opacity=".25"/>
            <stop offset=".87" stop-color="#304955" stop-opacity=".78"/><stop offset="1" stop-color="#243a42"/>
          </linearGradient>
          <linearGradient id="{uid}-glass" x1=".8" y1=".94" x2=".15" y2=".07">
            <stop stop-color="#d7ffff" stop-opacity=".86"/><stop offset=".22" stop-color="#c5fff9" stop-opacity=".23"/>
            <stop offset=".48" stop-color="#2b566b" stop-opacity=".08"/><stop offset=".69" stop-color="#376077" stop-opacity=".24"/>
            <stop offset=".7" stop-color="#f6ffff" stop-opacity=".39"/><stop offset="1" stop-color="#fff4e8" stop-opacity=".06"/>
          </linearGradient>
          <linearGradient id="{uid}-silver" x2=".67" y2=".94">
            <stop stop-color="#ffe8df"/><stop offset=".21" stop-color="#f0fcff" stop-opacity=".12"/>
            <stop offset=".47" stop-color="#e3ffff"/><stop offset=".63" stop-color="#f5efef" stop-opacity=".25"/>
            <stop offset=".88" stop-color="#99dbeb"/><stop offset="1" stop-color="#effffa"/>
          </linearGradient>
          <linearGradient id="{uid}-slate" x1=".82" y1="0" x2=".33" y2="1">
            <stop stop-color="#263947" stop-opacity=".65"/><stop offset=".26" stop-color="#202b3a" stop-opacity=".94"/>
            <stop offset=".57" stop-color="#354f5c" stop-opacity=".86"/><stop offset="1" stop-color="#395867" stop-opacity=".14"/>
          </linearGradient>
          <linearGradient id="{uid}-ruby" x1=".2" y1=".1" x2=".95" y2=".95">
            <stop stop-color="#ffabbb"/><stop offset=".27" stop-color="#e84b63"/><stop offset=".68" stop-color="#9e1b3e"/><stop offset="1" stop-color="#4e1b37"/>
          </linearGradient>
          <radialGradient id="{uid}-shadow">
            <stop stop-color="#1b2c3a" stop-opacity=".91"/><stop offset=".52" stop-color="#243b49" stop-opacity=".65"/>
            <stop offset="1" stop-color="#315162" stop-opacity="0"/>
          </radialGradient>
          <image id="{uid}-wolf" width="460" height="690" href={wolfFallback ? originalWolf : compact ? smallWolf : ready && highDensity ? largeWolf : wolf}
              onload={() => wolfReady = true} onerror={() => wolfFallback = true}/>
          <image id="{uid}-girl" width="454" height="681" href={mirrorFallback ? originalMirror : compact ? smallMirror : ready && highDensity ? largeMirror : mirror}
              onload={() => mirrorReady = true} onerror={() => mirrorFallback = true}/>

          <!-- Keep both portraits and the glint on the handheld mirror in the same camera plane. -->
          <clipPath id="{uid}-profile"><path d="M586 0 533 418 628 660H1000V0Z"/></clipPath>
          <g id="{uid}-cast">
            <use class="wolf" href="#{uid}-wolf" x="20" y="-28"/>
            <g class="maiden" clip-path="url(#{uid}-profile)">
              <use href="#{uid}-girl" x="525" y="-3"/>
            </g>
            <rect width="1000" height="660" fill="url(#{uid}-tint)"/>
            <rect width="1000" height="660" fill="url(#{uid}-water)"/>
          </g>
          <!-- Reflection sources are cropped below the chin before they enter the moving facets. -->
          <clipPath id="{uid}-fabric"><rect y="301" width="460" height="380"/></clipPath>
          <g id="{uid}-sleeve" clip-path="url(#{uid}-fabric)"><use href="#{uid}-wolf"/></g>
          <g id="{uid}-lace" clip-path="url(#{uid}-fabric)"><use href="#{uid}-girl"/></g>
          <path id="{uid}-west" d="M-5 393 253 260 94 377 2 484ZM31 577 357 320 272 461Z"/>
          <path id="{uid}-east" d="M780 430 1003 258 1000 383 939 474ZM638 376 883 539 756 512Z"/>
          <clipPath id="{uid}-left"><use href="#{uid}-west"/></clipPath>
          <clipPath id="{uid}-right"><use href="#{uid}-east"/></clipPath>
          <g id="{uid}-glint">
            <ellipse rx="26" ry="14" fill="url(#{uid}-day)" opacity=".45"/>
            <path d="M-54 0Q-3-1-2-2L0-15 1-3Q2-1 54 0 3 1 2 2L0 15-1 3Q-2 1-54 0" fill="#fffffa"/>
          </g>
          <g id="{uid}-splinters">
            <path d="M0 5 14 0 11 9ZM27 6 32 9 25 14ZM30-7 41-13 34-3ZM50 12 64 12 57 18ZM68 4 74-4 71 6ZM93-7 101-2 88-4ZM113-10 117-22 121-18ZM141-8 151-7 141-4ZM169-11 173-16 174-12ZM203-14 212-19 209-11Z"/>
            <path d="M6 23 17 21 14 17ZM51-14 60-17 56-7ZM74 19 87 22 81 24ZM109 3 115 9 123 6ZM148-28 158-33 151-21ZM167 6 185 2 177 7ZM195-5 201-8 202-4Z" opacity=".58"/>
            <path d="M11 6 15 9 14 7ZM22 13 27 17 23 15ZM39 21 47 17 44 22ZM42 3 51 0 43 6ZM64 0 72-14 64-10ZM71 27 76 25 78 31ZM92-19 110-13 98-12ZM92 6 105 8 101 12ZM132-6 135 2 134-10ZM118-30 119-25 129-31ZM164-25 166-21 169-29ZM193-19 187-12 188-17Z" opacity=".8"/>
          </g>
        </defs>

        <rect width="1000" height="660" fill="url(#{uid}-sky)"/>
        <ellipse cx="110" cy="215" rx="330" ry="222" fill="url(#{uid}-rose)"/>
        <ellipse cx="914" cy="198" rx="388" ry="286" fill="url(#{uid}-day)"/>
        <path fill="url(#{uid}-glass)" d="M-10 85 169-6 72 85 0 270ZM263 0 392 136 339 0ZM413 0 455 223 570-8ZM642 0 517 96 728 4ZM1005 4 953 98 846 131Z"/>
        <path fill="#526977" opacity=".25" d="M0 293 90 226 147 158 251 240 467 63 550 129 690 43 863 195 931 215 1000 162V415H0Z"/>
        <use class="portrait-layer" href="#{uid}-cast"/>
        <ellipse cx="17" cy="265" rx="183" ry="159" fill="url(#{uid}-rose)" opacity=".36"/>
        <ellipse cx="991" cy="276" rx="218" ry="205" fill="url(#{uid}-day)" opacity=".56"/>
        <path fill="url(#{uid}-glass)" d="M-4 186 93 337 60 434 146 564 24 483 0 578ZM1001 127 952 308 941 569 1010 655Z"/>
        <g class="center-glass">
          <path fill="url(#{uid}-slate)" d="M374-4 483 181 551-1H685L556 116 455 245 711 614 613 660H136L345 378 423 293 436 167Z"/>
          <path fill="#151e2d" opacity=".69" d="M476 0 503 82 464 190 565 0H617L431 266 454 186ZM549 194 416 312 583 221 617 144Z"/>
          <path fill="#913449" opacity=".52" d="M388 0 472 176 455 73ZM382 208 437 168 322 375Z"/>
          <path fill="#bddbe1" opacity=".29" d="M376 224 489 98 418 216ZM589 0 447 230 536 108ZM457 275 596 161 547 229Z"/>
          <path fill="url(#{uid}-glass)" d="M478 151 439-10 468 15ZM462 202 583 63 704-6ZM579 132 410 315 447 239ZM503 247 662 126 575 216Z"/>
          <path fill="none" stroke="url(#{uid}-silver)" stroke-width=".8" d="M371 -8 452 239 515 175 570 74 720-6M452 239 376 303 467 104 482 38 539-8"/>
          <path fill="url(#{uid}-silver)" d="M419 206 482 38 461 112ZM480 152 570 74 533 111ZM409 111 453 239 446 230Z"/>
          <path fill="url(#{uid}-glass)" d="M412 286 521 209 633 89 553 223ZM481 257 544 225 497 276Z"/>
        </g>
        <ellipse cx="502" cy="429" rx="263" ry="211" fill="url(#{uid}-shadow)"/>

        <g class="hand-light" transform="translate(0 -15)">
          <path fill="url(#{uid}-glass)" d="M725 208 607 287 474 318 650 258Z"/>
          <path fill="none" stroke="url(#{uid}-silver)" stroke-width=".85" d="M725 208 626 270 474 318 387 285 293 332M626 270 665 346 810 456"/>
          <use href="#{uid}-glint" transform="translate(725 208) rotate(-31) scale(.86)"/>
        </g>

        <!-- Only the loose glass follows the pointer. The cast and its fracture stay registered. -->
        <g class="pan" bind:this={pan}>
          <g class="facets">
            <g clip-path="url(#{uid}-left)">
              <use href="#{uid}-sleeve" opacity=".64" transform="translate(29 -97) rotate(16 170 340)"/>
              <path fill="#ffa4b6" opacity=".2" d="M0 194H383V590H0Z"/>
            </g>
            <g clip-path="url(#{uid}-right)">
              <use href="#{uid}-lace" opacity=".68" transform="translate(1112 -95) scale(-1 1) rotate(12 120 400)"/>
              <path fill="#9df7f2" opacity=".32" d="M600 197H1000V574H600Z"/>
            </g>
            <g fill="url(#{uid}-glass)" stroke="url(#{uid}-silver)" stroke-width=".9">
              <use href="#{uid}-west"/><use href="#{uid}-east"/>
              <path d="M-6 146 121 38 47 138 37 145ZM-14 573 150 472 100 590 53 615ZM877 287 989 83 1007 219ZM913 518 1006 478 1002 618Z"/>
            </g>
            <path fill="url(#{uid}-silver)" d="M-6 395 253 260 73 355ZM357 320 31 577 106 523ZM780 430 1002 258 915 331ZM638 376 883 539 688 413ZM882 278 989 83 946 173Z"/>
            <path fill="#f1fffe" opacity=".35" d="M254 260 155 325 94 377 40 436ZM357 320 272 461 237 482ZM1000 332 939 474 915 468ZM709 438 756 512 639 377Z"/>
            <path fill="#fefffd" d="M109 364 253 260 182 314ZM84 538 279 380 250 407ZM779 430 920 322 841 385ZM940 474 999 383 950 455Z"/>
          </g>

          <g class="shards">
            <g class="fall">
              <use href="#{uid}-splinters" fill="#b32348" transform="translate(263 298) rotate(-29) scale(.77)"/>
              <use href="#{uid}-splinters" fill="#ffeadd" transform="translate(228 332) rotate(-24) scale(.62)"/>
              <use href="#{uid}-splinters" fill="#fae6df" transform="translate(202 308) rotate(151) scale(.6)"/>
              <path fill="url(#{uid}-ruby)" d="M40 194 68 145 92 136ZM105 390 163 308 150 348ZM262 302 305 278 281 300ZM311 268 327 232 330 276ZM371 247 406 250 381 240Z"/>
              <path fill="#ffadb0" d="M40 194 92 136 62 163ZM163 308 135 355 150 348ZM311 268 327 232 319 264Z"/>
            </g>
            <g class="rise">
              <use href="#{uid}-splinters" fill="#af143e" transform="translate(830 306) rotate(149) scale(.73)"/>
              <use href="#{uid}-splinters" fill="#b52b4b" transform="translate(747 333) rotate(26) scale(.48)"/>
              <use href="#{uid}-splinters" fill="#fff7eb" transform="translate(766 355) rotate(-17) scale(.84)"/>
              <path fill="url(#{uid}-ruby)" d="M660 364 686 339 681 358ZM693 384 748 410 769 412ZM767 338 820 301 799 327ZM851 416 874 454 895 462ZM939 190 973 142 960 169Z"/>
              <path fill="#ffbbaa" d="M767 338 820 301 791 326ZM693 384 769 412 738 398Z"/>
            </g>
            <path fill="url(#{uid}-ruby)" d="M451 79 486 36 470 66Z"/>
            <path fill="url(#{uid}-silver)" d="M42 498 166 451 104 484ZM462 162 492 118 482 156ZM543 128 624 44 590 98ZM835 353 873 309 883 314ZM906 372 989 332 961 356ZM211 511 246 476 234 504Z"/>
          </g>
          <g class="flare">
            <g class="glints">
              <ellipse cx="118" cy="321" rx="115" ry="93" fill="url(#{uid}-rose)" opacity=".53"/>
              <ellipse cx="920" cy="423" rx="135" ry="112" fill="url(#{uid}-day)" opacity=".5"/>
              <ellipse cx="450" cy="236" rx="46" ry="37" fill="url(#{uid}-day)" opacity=".24"/>
              <use href="#{uid}-glint" transform="translate(118 329) rotate(-27)"/>
              <use href="#{uid}-glint" transform="translate(452 239) rotate(-41) scale(.72)"/>
              <use href="#{uid}-glint" transform="translate(837 386) rotate(-38) scale(.87)"/>
              <use href="#{uid}-glint" transform="translate(268 390) rotate(-38) scale(.43)"/>
            </g>
          </g>
        </g>
      </svg>
    </div>
    <MirrorDust/>
</div>

<style>
    .mirror {
        position:absolute; inset:0; overflow:hidden; pointer-events:none; isolation:isolate; contain:paint;
        background:radial-gradient(ellipse at 100% 100%,#72979e,transparent 48%),
            radial-gradient(ellipse at 0 60%,#617981,transparent 48%),linear-gradient(#516c78,#213741);
    }
    .covered { --motion-state:paused; }
    .glass { position:absolute; inset:-10px; }
    .mirror-motion {display:block; width:100%; height:100%;}
    .mirror::after {
        content:''; position:absolute; inset:0;
        background:linear-gradient(#162434ba,transparent calc(var(--header-height) * 1.68)),
            linear-gradient(0deg,#19343e72,transparent 16%);
    }
    @media (min-aspect-ratio: 21/9) {
        .mirror {
            background:linear-gradient(116deg,transparent 9%,#fff1 9.1%,transparent 18%),
                linear-gradient(0deg,#314b56,transparent 58%),linear-gradient(104deg,#6f384b,#e9a4a6 22%,#c8eeee 75%,#819fac);
        }
        .glass {max-width:238dvh; margin-inline:auto; mask-image:linear-gradient(90deg,transparent,#000 9% 91%,transparent);}
    }
    @media (max-aspect-ratio: 3/2) {
        .glass {bottom:auto; height:72vw; mask-image:linear-gradient(#000 74%,transparent 99%);}
    }
    @media (max-aspect-ratio: 6/5) {
        .glass {height:85vw;}
        .wolf {translate:54px 0;}
        .fall {transform:translate(35px,38px);}
        .rise {transform:translate(-35px,20px);}
        .maiden,.hand-light {translate:-56px 0;}
        .center-glass {transform-origin:50% 0; scale:.64 1;}
    }
    @media (max-aspect-ratio: 4/5) {
        .glass {
            top:calc(var(--header-height) - 22px); height:min(109vw,62dvh);
            mask-image:linear-gradient(transparent,#000 11%,#000 68%,transparent);
        }
        .wolf {translate:94px 0;}
        .fall {transform:translate(62px,62px);}
        .rise {transform:translate(-74px,24px);}
        .maiden,.hand-light {translate:-92px 0;}
        .center-glass {scale:.4 1;}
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
        .glints {animation:shine 5s ease-in-out infinite alternate;}
        .fall,.rise {
            will-change:transform; transform-box:fill-box; transform-origin:center;
            animation:float 8s ease-in-out infinite alternate; transition:translate .65s ease-out;
        }
        .rise {animation-delay:-5s; animation-duration:10s;}
        .entering .fall {translate:-22px 9px;}
        .entering .rise {translate:21px -11px;}
        .mirror-motion * {animation-play-state:var(--motion-state,running) !important;}
    }
    @keyframes shine { from { opacity:.53; } to { opacity:1; } }
    @keyframes float {from {rotate:-1deg;} to {rotate:1.5deg;}}
</style>

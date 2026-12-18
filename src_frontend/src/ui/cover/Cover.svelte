<script lang="ts">
    import { FRONTEND_VERSION } from '../../data/version';
    import { routeHref } from '../route';
    let { enter, active }: { active: boolean; enter: () => void } = $props();
</script>

<section class="cover" inert={!active}>
    <div class="identity">
        <h1 aria-label="狼人杀">
            <svg viewBox="0 0 438 165" aria-hidden="true">
                <defs>
                    <linearGradient id="porcelain" x2=".15" y2="1">
                        <stop stop-color="#fff"/><stop offset=".64" stop-color="#f4ffff"/><stop offset="1" stop-color="#a6c2d4"/>
                    </linearGradient>
                    <!-- Chisel cuts in the three ideograms echo the fracture across the scene. -->
                    <g id="letters" fill-rule="evenodd">
                        <path d="M9 41 24 34Q35 41 42 48L61 18 65 36 49 56Q59 80 39 137L9 151 27 131Q38 97 37 87L3 111 35 67 32 61 4 77 26 53Z"/>
                        <path d="M92 13 115 20 104 36 98 33ZM64 37 80 41 130 34 135 29 142 36 122 92 113 86 81 88 70 121 91 115 43 151 52 133 72 49ZM89 51 86 62 117 58 120 46ZM84 71 82 79 112 76 115 67Z"/>
                        <path d="M89 88 105 85 111 104 144 84 135 101 114 109 147 144 115 135Z"/>
                        <path d="M235 31 254 20 234 65 238 75Q250 110 284 136L250 131Q229 108 226 80 204 126 131 158 200 103 222 45L219 33Z"/>
                        <path d="M301 37 325 32 354 46 393 14 408 24 366 52 407 72 381 75 350 61 279 91 337 53Z"/>
                        <path d="M343 67 363 65 357 85 411 80 398 93 354 96 340 145 319 155 302 130 322 135 334 98 284 103 289 91 338 87Z"/>
                        <path d="M305 105 320 105 314 117 269 140ZM363 101 385 105 417 142 387 133Z"/>
                    </g>
                    <clipPath id="slice"><path d="M0 140 438 32V42L0 144Z"/></clipPath>
                    <linearGradient id="sheen">
                        <stop stop-color="#fff" stop-opacity="0"/><stop offset=".54" stop-color="#aefaff"/><stop offset="1" stop-color="#fff" stop-opacity="0"/>
                    </linearGradient>
                    <clipPath id="letter-edge"><use href="#letters"/></clipPath>
                </defs>
                <use href="#letters" fill="#101327" stroke="#101327" stroke-width="6" opacity=".64" y="4"/>
                <use href="#letters" fill="#fd2c62" x="-2.5" y="2.5"/>
                <use href="#letters" fill="#46eaff" x="2" y="-1"/>
                <use href="#letters" fill="url(#porcelain)"/>
                <path d="M7 142 434 32 7 146Z" fill="#071222"/>
                <use href="#letters" fill="#defbff" clip-path="url(#slice)" x="-6"/>
                <g clip-path="url(#letter-edge)"><path class="shine" fill="url(#sheen)" d="M-120 0H-38L-90 165H-172Z"/></g>
                <path fill="#fff" d="M218 0 220 20 243 22 220 24 215 48 215 24 192 22 215 20Z"/>
            </svg>
        </h1>
        <div class="wordmark">LYCANMASX</div>
    </div>
    <div class="gate">
        <button id="enter-game" class="primary cut" onclick={enter}>进入游戏<span aria-hidden="true">❯❯</span></button>
        <a id="cover-guide" class="cut" href={routeHref('login','guide')}>角色图鉴</a>
    </div>
    <small>{FRONTEND_VERSION}</small>
</section>

<style>
    .cover {
        min-height:max(390px, calc(100dvh - var(--header-height))); display:flex; flex-direction:column; align-items:center;
        justify-content:center; padding:0 0 clamp(38px,10vh,124px); position:absolute; inset:0 0 auto; text-align:center;
        /* Keep the same compositing surface at both ends of the crossfade. */
        will-change:opacity;
    }
    .cover[inert] {
        visibility:hidden; opacity:0; pointer-events:none;
    }
    .identity { width:clamp(260px,34vw,620px); max-width:96vw; text-shadow:0 2px 5px #060f24; }
    h1 svg { width:100%; display:block; }
    .wordmark { display:flex; align-items:center; justify-content:center; gap:3%; color:white;
        font:600 clamp(13px,1.35vw,26px)/1.4 Georgia,serif; letter-spacing:.47em; text-indent:.47em; }
    .wordmark::before,.wordmark::after { content:''; width:20%; height:6px; background:linear-gradient(90deg,#ff4c82,#fff); clip-path:polygon(0 50%,91% 37%,94% 0,100% 50%,94% 100%,91% 63%); }
    .wordmark::after { transform:scaleX(-1); background:linear-gradient(90deg,#53deff,#fff); }
    .gate { display:grid; gap:10px; width:clamp(196px,17vw,282px); margin-top:clamp(28px,7dvh,86px); }
    .gate .cut { display:grid; align-items:center; justify-self:stretch; justify-content:center; min-height:clamp(46px,5.8dvh,68px); letter-spacing:.28em; text-indent:.28em; font-weight:650; }
    .gate .primary { font-size:clamp(17px,1.35vw,23px); }
    .gate span { position:absolute; right:9%; font:12px/1 system-ui; letter-spacing:-.2em; }
    small { position:absolute; bottom:16px; color:#c9dbe3; text-shadow:0 1px 3px #000; font:11px var(--latin); letter-spacing:.18em; }
    @media(max-aspect-ratio:7/5) {
        .cover { justify-content:flex-start; padding-top:max(32px,calc(39vw - var(--header-height))); }
        .identity { width:46vw; }
        .gate {margin-top:4vh;}
    }
    @media(max-aspect-ratio:4/5) {
        .cover { padding-top:max(28px,calc(58vw + 4vh - var(--header-height))); }
        .identity {width:min(78vw,416px);}
        .gate {margin-top:clamp(24px,6vh,68px);}
    }
    @media(min-aspect-ratio:3/5) and (max-aspect-ratio:4/5) {
        .identity {max-width:calc(100% - 2 * var(--rail-space));}
    }
    @media(max-height:510px) and (min-aspect-ratio:7/5) {
        .cover { min-height:calc(100dvh - var(--header-height)); padding-bottom:22px; }
        .identity {width:min(32vw,56vh);}
        .gate {margin-top:14px;gap:6px;}
        small { display:none; }
    }
    @media(prefers-reduced-motion:no-preference) {
        .cover {transition:opacity .38s ease-out;}
        .cover[inert] {transition:opacity .24s,visibility 0s .24s; --motion-state:paused;}
        .gate {transition:translate .34s ease-out;}
        .cover[inert] .gate {translate:0 8px;}
        .shine {animation:sweep 7.7s linear infinite; animation-play-state:var(--motion-state,running);}
        .gate .cut {transition:clip-path .2s,filter .2s,translate .18s;}
        .gate .cut:hover {clip-path:polygon(24px 0,100% 0,100% calc(100% - 6px),calc(100% - 6px) 100%,0 100%,0 24px);}
        .gate .cut:active {translate:0 2px;}
        @keyframes sweep {0%,83% {translate:0} 100% {translate:640px}}
    }
</style>

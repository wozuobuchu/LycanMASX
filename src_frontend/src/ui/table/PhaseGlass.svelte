<div class="reflection" aria-hidden="true">
    <i></i>
    <svg viewBox="0 0 760 182" preserveAspectRatio="none">
        <path d="M0 156 125 62 69 182M496 182 760 98 658 182M351 0 286 64 426 0M693 0 635 107 760 44"
            stroke="currentColor" stroke-width=".9" fill="none" opacity=".48"/>
        <path d="M653 137 728 122 696 159ZM340 29 302 49 328 24ZM682 13 690 0 670 0Z" fill="currentColor" opacity=".45"/>
        <path d="M569 159 580 152 707 115Z" fill="#fff"/>
    </svg>
</div>

<style>
    .reflection, i, svg {position:absolute; inset:0; width:100%; height:100%; pointer-events:none;}
    .reflection {color:var(--phase-color,var(--accent)); opacity:.76; z-index:-1; overflow:hidden;}
    i {
        background:linear-gradient(138deg,transparent,currentColor 42%,transparent 68%); opacity:.23;
        clip-path:polygon(0 86%,16.45% 34%,9% 100%,65.3% 100%,100% 54%,86.6% 100%,0 100%);
    }
    .reflection::before {content:''; position:absolute; inset:0; background:linear-gradient(114deg,#92ebff38,transparent 68%,#95c3f83d);
        clip-path:polygon(46% 0,37.6% 35%,56% 0,91.2% 0,83.55% 58.8%,100% 24%,100% 0);}
    @media(prefers-reduced-motion:no-preference) {
        i {animation:refraction 8.7s ease-in-out infinite alternate; animation-play-state:var(--motion-state,running);}
        @keyframes refraction {to {opacity:.14; transform:translate(3%,-4%) scale(1.07);}}
        :global(.landscape:has([data-motion=sunrise])) .reflection::after {
            content:''; position:absolute; inset:0;
            background:linear-gradient(125deg,transparent 28%,#ffdb9d 48%,#fff 49%,transparent 63%);
            animation:ray .94s ease-in-out both;
        }
        @keyframes ray {from {translate:-70% 0; opacity:0;} 46% {opacity:.7;} to {translate:70% 0; opacity:0;}}
    }
</style>

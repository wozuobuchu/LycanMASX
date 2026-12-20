<div class="dust" aria-hidden="true">
    {#each Array(26) as _, i}
        <i style:left={(i * 37 + 13) % 100 + '%'} style:top={35 + (i * 17) % 62 + '%'}
            style:--angle={i * 53 + 'deg'} style:--size={4 + (i * 13) % 21 + 'px'}
            style:animation-delay={-i * 1.34 + 's'} style:animation-duration={9 + i % 5 + 's'}></i>
    {/each}
</div>
<style>
    .dust { position:absolute; inset:0; overflow:hidden; pointer-events:none; }
    i {
        position:absolute; width:var(--size); aspect-ratio:1; opacity:.6;
        clip-path:polygon(0 22%,100% 0,23% 94%); transform:rotate(var(--angle));
        background:linear-gradient(35deg,#820427,#fc0e41 55%,#ff859b);
    }
    i:nth-child(3n) { background:linear-gradient(-60deg,#45bcff22,#a4f5ff 75%,#e2fdff); }
    i:nth-child(4n) { background:linear-gradient(140deg,#527488,#080815 50%); }
    @media(prefers-reduced-motion:no-preference) {
        i { animation:drift linear infinite; animation-play-state:var(--motion-state,running); }
    }
    @keyframes drift {
        0% { opacity:0; }
        30%,70% { opacity:.82; }
        100% { transform:translate(42px,-125px) rotate(calc(var(--angle) + 128deg)); opacity:0; }
    }
    @media(prefers-reduced-motion:no-preference) and (min-width:701px) {
        .dust::before,.dust::after {
            content:''; position:absolute; left:-7vw; top:74%; width:15vw; aspect-ratio:1;
            clip-path:polygon(0 12%,92% 0,12% 48%,30% 22%); opacity:0;
            background:linear-gradient(145deg,#ffe9e8,#d91f5659 24%,#97133922 40%);
            animation:glide 17s infinite ease-out; animation-play-state:var(--motion-state,running);
        }
        .dust::after {left:auto; right:-6vw; scale:-1 1; animation-delay:-9s; background:linear-gradient(145deg,#b4f9ff,#47a9c244 22%,transparent 50%);}
        @keyframes glide {0%,66% {opacity:0;} 78% {opacity:.65;} 100% {transform:translate(5vw,-22vh) rotate(36deg);opacity:0;}}
    }
    @media(max-width:700px) { i:nth-child(n+13) {display:none} }
</style>

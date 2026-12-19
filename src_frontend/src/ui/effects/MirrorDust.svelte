<div class="dust" aria-hidden="true">
    {#each Array(42) as _, i}
        <i style:left={(i * 37 + 13) % 100 + '%'} style:top={(i * 23 + 7) % 103 + '%'}
            style:--angle={i * 53 + 'deg'} style:--size={1 + i % 4 + 'px'}
            style:animation-delay={-i * 1.34 + 's'} style:animation-duration={10 + i % 7 + 's'}></i>
    {/each}
</div>
<style>
    .dust {position:absolute; inset:0; overflow:hidden; pointer-events:none;}
    .dust::before,.dust::after {
        content:''; position:absolute; bottom:0; width:44%; height:53%;
        background:linear-gradient(138deg,transparent 18%,#ffe9e827 46%,#ffede620 50%,#f6eae908 50.2%,transparent);
        clip-path:polygon(0 0,64% 39%,100% 88%,70% 71%,22% 100%,0 100%);
    }
    .dust::after {
        right:0; background:linear-gradient(-45deg,#defefa2b,transparent 44%,#ddffff20 44.2%,transparent 75%);
        clip-path:polygon(100% 5%,31% 68%,68% 54%,17% 100%,100% 100%);
    }
    i {
        position:absolute; width:var(--size); aspect-ratio:1; opacity:.72;
        rotate:var(--angle); background:#fffff2; box-shadow:0 0 6px 1px #f4fffc6b;
    }
    i:nth-child(5n) {
        width:clamp(14px,2.2vw,56px); aspect-ratio:1.7;
        clip-path:polygon(0 22%,100% 0,41% 61%,25% 64%);
        background:linear-gradient(147deg,#fff7dc 18%,#fff4df26 33%,#e0fafa8c 34%,#f7ffff 60%);
    }
    @media(prefers-reduced-motion:no-preference) {
        i {animation:drift linear infinite; animation-play-state:var(--motion-state,running);}
    }
    @keyframes drift {
        0% {opacity:0;}
        26%,68% {opacity:.78;}
        100% {transform:translate(20px,-82px) rotate(55deg); opacity:0;}
    }
    @media(max-width:700px) {i:nth-child(n+23) {display:none;}}
</style>

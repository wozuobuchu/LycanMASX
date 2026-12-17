<script lang="ts">
    import { onMount } from 'svelte';
    import { cardBack } from '../../data/game-art';

    let sheet:HTMLDivElement;
    let flights=$state<{x:number; y:number; angle:number}[]>([]);
    onMount(()=>{
        if(matchMedia('(prefers-reduced-motion:reduce)').matches) return;
        const court=sheet.parentElement!;
        const box=sheet.getBoundingClientRect();
        const mirror=court.querySelector('.landscape')!.getBoundingClientRect();
        const x=mirror.x+mirror.width/2, y=mirror.y+mirror.height*.62;
        const copy=court.querySelector('.phase-copy')!.getBoundingClientRect();
        sheet.style.setProperty('--safe', (copy.bottom-box.y+4)+'px');
        sheet.style.setProperty('--x', x-box.x+'px');
        sheet.style.setProperty('--y', y-box.y+'px');
        const list=court.querySelector('.roster-list')!;
        flights=[...court.querySelectorAll('.seat-wrap')].flatMap(cell=>{
            const wing=cell.parentElement!;
            const clip=(wing.clientWidth ? wing : list).getBoundingClientRect();
            const place=cell.getBoundingClientRect();
            const cx=place.x+place.width/2, cy=place.y+place.height/2;
            if(place.bottom<=clip.top || place.top>=clip.bottom) return [];
            return [{x:cx-x,y:Math.min(clip.bottom-8,Math.max(clip.top+8,cy))-y,angle:cx>x ? 18 : -18}];
        });
        // Cancel a decorative flight when its landing coordinates cease to be valid.
        const stop=()=>{flights=[];};
        window.addEventListener('resize',stop);
        court.addEventListener('scroll',stop,true);
        return ()=>{window.removeEventListener('resize',stop);court.removeEventListener('scroll',stop,true);};
    });
</script>

<div class="flights" bind:this={sheet} aria-hidden="true">
    {#each flights as card,i}
        <img src={cardBack} alt="" style:--dx={card.x+'px'} style:--dy={card.y+'px'} style:--spin={card.angle+'deg'}
            style:animation-delay={i*.46/Math.max(1,flights.length-1)+'s'}/>
    {/each}
</div>

<style>
    .flights {position:absolute; inset:0; z-index:3; overflow:hidden; pointer-events:none;}
    .flights {mask-image:radial-gradient(ellipse 123px 139px at var(--x) calc(var(--safe) - 94px),transparent 68%,black 78%);}
    @container table (width < 900px) {
        .flights {mask-image:linear-gradient(transparent var(--safe),black calc(var(--safe) + 12px));}
    }
    img {position:absolute; left:var(--x); top:var(--y); width:40px; height:60px; margin:-30px -20px; opacity:0;}
    @media(prefers-reduced-motion:no-preference) {
        img {animation:fly .94s cubic-bezier(.34,.06,.18,1) both; animation-play-state:var(--motion-state,running);}
        @keyframes fly {
            0% {transform:scale(.36); opacity:0;}
            15% {transform:translateY(-6px) rotate(var(--spin)) scale(1.18); opacity:1;}
            78% {transform:translate(var(--dx),var(--dy)) rotate(calc(-1 * var(--spin))); opacity:1;}
            100% {transform:translate(var(--dx),var(--dy)) scale(.5);opacity:0;}
        }
    }
</style>

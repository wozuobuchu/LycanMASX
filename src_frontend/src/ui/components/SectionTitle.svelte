<script lang="ts">
    let { title, english, level = 'h2' }: {title: string; english: string; level?: 'h1'|'h2'|'h3'} = $props();
</script>

<div class="section-title">
    <svelte:element this={level}><strong>{title.slice(0, Math.ceil(title.length/2))}</strong>{title.slice(Math.ceil(title.length/2))}</svelte:element>
    <small aria-hidden="true">{english}</small>
</div>

<style>
    .section-title {
        --tone: var(--tint, var(--accent));
        position: relative; isolation:isolate; display:flex; flex-wrap:wrap; align-items:baseline; gap:0 14px;
        width:fit-content; max-width:calc(100% - 19px); margin-left:19px; padding:6px 18px 7px 13px;
        color:var(--tone); background:linear-gradient(100deg, color-mix(in srgb, var(--tone) 6%,transparent),color-mix(in srgb, var(--tone) 12%,transparent));
    }
    .section-title::before {
        content:''; position:absolute; top:50%; left:-18px; transform:translateY(-50%); height:54%; width:5px;
        background:var(--tone); box-shadow:7px 0 color-mix(in srgb,var(--tone) 38%, transparent);
    }
    .section-title::after {
        content:''; position:absolute; inset:0; z-index:-1;
        background:radial-gradient(currentColor .7px,transparent 1px) right top / 5px 5px;
        border:1px solid; mask:linear-gradient(90deg, #000 4px,transparent 4px calc(100% - 4px),#000 0) top/100% 4px no-repeat,
        linear-gradient(90deg, #000 4px,transparent 4px calc(100% - 4px),#000 0) bottom/100% 4px no-repeat,linear-gradient(100deg,transparent 12%,#0003);
        opacity:.55;
    }
    :is(h1,h2,h3) {margin:0; font:400 var(--title-size,clamp(24px,3vw,31px))/1.22 var(--title-font); letter-spacing:-.04em;}
    strong {font-weight:900; margin-right:.14em; -webkit-text-stroke:.035em;}
    small {font:650 10px/1.4 var(--latin); letter-spacing:.18em; opacity:.82;}
</style>

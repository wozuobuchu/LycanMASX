<script lang="ts">
    import ArchiveScene from './scenes/ArchiveScene.svelte';
    import SectionTitle from './components/SectionTitle.svelte';
    import Icon from './Icon.svelte';
    let { backHref, inRoom }: { backHref: string; inRoom: boolean } = $props();
</script>

<section class="page-heading"><SectionTitle title="对局复盘" english="REPLAY" level="h1"/></section>
<section class="empty-state">
    <ArchiveScene view="replay"/>
    <span class="empty-symbol"><Icon name="replay" /></span>
    <h2>本机录像</h2>
    <p>联机时会自动记录当前身份可见的对局。复盘浏览与导出将在后续阶段开放。</p>
    <a class="primary cut" href={backHref}>{inRoom ? '返回牌桌' : '返回大厅'} <Icon name="forward" /></a>
</section>

<style>
    .empty-state {
        min-height:clamp(300px,49dvh,560px); display:grid; justify-items:start; align-content:center; padding:clamp(18px,5vw,78px);
        text-align:left; position:relative; isolation:isolate; background:var(--panel);
        border-block:1px solid var(--hairline); clip-path:polygon(0 0,100% 0,100% calc(100% - 28px),calc(100% - 28px) 100%,0 100%);
    }
    .empty-state p {max-width:26em; color:#cee6eb; text-shadow:0 1px 4px #020911;}
    .empty-state .primary {padding-inline:20px;}
    .empty-symbol {color:var(--accent);}
    .empty-state::before {content:'';position:absolute;inset:0;z-index:-1;background:linear-gradient(95deg,#14272ef2,#23343baf 42%,#1025311a);}
    @media(max-width:600px){.empty-state::before {background:#13272ec2;}}
</style>

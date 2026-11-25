<script lang="ts">
    import Icon from './Icon.svelte';
    let { backHref, inRoom }: { backHref: string; inRoom: boolean } = $props();
</script>

<section class="page-heading"><h1>对局复盘</h1><p>查看当前浏览器保存的对局记录。</p></section>
<section class="empty-state">
    <span class="empty-symbol"><Icon name="replay" /></span>
    <h2>本机录像</h2>
    <p>联机时会自动记录当前身份可见的对局。复盘浏览与导出将在后续阶段开放。</p>
    <a class="primary" href={backHref}>{inRoom ? '返回牌桌' : '返回大厅'} <Icon name="forward" /></a>
</section>

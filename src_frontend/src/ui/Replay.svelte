<script lang="ts">
    import Icon from './Icon.svelte';
    let { lobbyHref }: { lobbyHref: string } = $props();
</script>

<section class="page-heading"><h1>对局复盘</h1><p>查看当前浏览器保存的对局记录。</p></section>
<section class="empty-state">
    <span class="empty-symbol"><Icon name="replay" /></span>
    <h2>还没有对局记录</h2>
    <p>当前为静态预览，可先进入大厅查看示例牌桌。</p>
    <a class="primary" href={lobbyHref}>返回大厅 <Icon name="forward" /></a>
</section>

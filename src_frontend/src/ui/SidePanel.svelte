<script lang="ts">
    import { onMount } from 'svelte';
    import Icon from './Icon.svelte';
    import CatalogList from './CatalogList.svelte';
    import { panels, routeHref, type GuideSection, type Panel, type View } from './route';
    import type { GameSession } from '../session/game-session.svelte';

    let { session, panel, view, section, close }: { session: GameSession; panel: Panel; view: View; section: GuideSection; close: () => void } = $props();
    let closeButton: HTMLButtonElement;
    const helpKeys = ['table', 'ai', 'tools'] as const;
    const help = $derived({
        table: { question: '如何进入牌桌？', answer: '点击「进入游戏」，选服注册后，在大厅创建或加入房间。房主可在「配牌与房规」自定义 4–16 张角色牌。每人选一席并准备，所有游玩席都有人在线并准备后，由房主发牌。' },
        ai: { question: '如何调度 AI 或测试连接？', answer: '在「AI 配置」中添加 AI，选中它后点击「测试联通」即可验证模型连接。进入房间后，在「房间调度」勾选 AI，依次点击「拉入当前房间」和「入座并准备」。' },
        tools: { question: '如何收起工具？', answer: '在左侧展开工具后，再次点击当前工具、点击关闭按钮或按 Esc 键即可收起。角色详情中可用方向键、滑动立绘或底部头像切换角色。' },
    });
    onMount(() => closeButton.focus({ preventScroll: true }));
</script>

<dialog open class={{ archive: panel === 'guide', 'ai-panel': panel === 'ai' }} id="tool-panel" aria-labelledby="panel-title">
    <header class="panel-head">
        <h2 id="panel-title">{panels[panel]}<small aria-hidden="true">{{guide:'ARCHIVE',help:'MANUAL',ai:'CONTROL'}[panel]}</small></h2>
        <button class="close" bind:this={closeButton} aria-label="关闭侧栏" onclick={close}><Icon name="close" /></button>
    </header>
    {#if panel === 'guide'}
        <nav class="guide-nav framed-tabs" aria-label="图鉴分类">
            <a href={routeHref(view, 'guide', 'roles')} aria-current={section === 'roles' ? 'page' : undefined}>角色图鉴</a>
            <a href={routeHref(view, 'guide', 'templates')} aria-current={section === 'templates' ? 'page' : undefined}>模板图鉴</a>
        </nav>
    {/if}
    {#key section}
        <div class="panel-body">
            {#if panel === 'help'}
                <CatalogList kind="help" keys={helpKeys} nameOf={key => help[key].question}>
                    {#snippet children(key: typeof helpKeys[number])}<p>{help[key].answer}</p>{/snippet}
                </CatalogList>
            {:else if panel === 'guide'}
                {#await import('./Guide.svelte')}<p role="status" class="loading">正在加载图鉴…</p>{:then mod}<mod.default {section} />{:catch}<p class="game-notice" role="alert">图鉴加载失败，请刷新重试。</p>{/await}
            {:else}
                {#await import('./AiManager.svelte')}<p role="status" class="loading">正在加载 AI 管理…</p>{:then mod}<mod.default {session} />{:catch}<p class="game-notice" role="alert">AI 管理加载失败，请刷新重试。</p>{/await}
            {/if}
        </div>
    {/key}
</dialog>

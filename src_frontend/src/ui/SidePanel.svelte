<script lang="ts">
    import { onMount } from 'svelte';
    import Icon from './Icon.svelte';
    import CatalogList from './CatalogList.svelte';
    import { panels, routeHref, type GuideSection, type Panel, type View } from './route';

    let { panel, view, section, close }: { panel: Panel; view: View; section: GuideSection; close: () => void } = $props();
    let closeButton: HTMLButtonElement;
    const helpKeys = ['table', 'ai', 'tools'] as const;
    const help = $derived({
        table: { question: '如何进入牌桌？', answer: '选服注册后，在大厅创建或加入房间。房主可在「配牌与房规」自定义 4–16 张角色牌。每人选一席并准备，所有游玩席都有人在线并准备后，由房主发牌。' },
        ai: { question: '如何验证 AI 直连？', answer: '打开「AI 管理」，选择厂商，填写对应模型和临时密钥，再点击「测试直连」。' },
        tools: { question: '如何收起工具？', answer: '再次点击当前工具、点击关闭按钮或按 Esc 键。' },
    });
    onMount(() => closeButton.focus({ preventScroll: true }));
</script>

<dialog open id="tool-panel" aria-labelledby="panel-title">
    <header class="panel-head">
        <h2 id="panel-title">{panels[panel]}</h2>
        <button class="close" bind:this={closeButton} aria-label="关闭侧栏" onclick={close}><Icon name="close" /></button>
    </header>
    {#if panel === 'guide'}
        <nav class="guide-nav" aria-label="图鉴分类">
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
                {#await import('./Guide.svelte')}<p>正在加载图鉴…</p>{:then mod}<mod.default {section} />{:catch}<p>图鉴加载失败，请刷新重试。</p>{/await}
            {:else}
                {#await import('./Probe.svelte')}<p>正在加载验证面板…</p>{:then mod}<mod.default />{:catch}<p>验证面板加载失败，请刷新重试。</p>{/await}
            {/if}
        </div>
    {/key}
</dialog>

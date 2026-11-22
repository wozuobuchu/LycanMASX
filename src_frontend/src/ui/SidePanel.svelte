<script lang="ts">
    import { onMount } from 'svelte';
    import Icon from './Icon.svelte';
    import { panels, routeHref, type GuideSection, type Panel, type View } from './route';

    let { panel, view, section, templateName, close }: { panel: Panel; view: View; section: GuideSection; templateName: string; close: () => void } = $props();
    let closeButton: HTMLButtonElement;
    onMount(() => closeButton.focus({ preventScroll: true }));
</script>

<dialog open id="tool-panel" aria-labelledby="panel-title">
    <header class="panel-head">
        <h2 id="panel-title">{panels[panel]}</h2>
        <button class="close" bind:this={closeButton} aria-label="关闭侧栏" onclick={close}><Icon name="close" /></button>
    </header>
    {#if panel === 'guide'}
        <nav class="guide-nav" aria-label="图鉴分类">
            <a href={routeHref(view, 'guide')} aria-current={section === 'roles' ? 'page' : undefined}>角色图鉴</a>
            <a href={routeHref(view, 'guide', 'templates')} aria-current={section === 'templates' ? 'page' : undefined}>模板图鉴</a>
        </nav>
    {/if}
    {#key section}
        <div class="panel-body">
            {#if panel === 'help'}
                <dl class="guide-list">
                    <div><dt>如何进入牌桌？</dt><dd>从大厅选择{templateName}，点击「查看牌桌」即可预览座位。</dd></div>
                    <div><dt>如何验证 AI 直连？</dt><dd>打开「AI 管理」，选择厂商，填写对应模型和临时密钥，再点击「测试直连」。</dd></div>
                    <div><dt>如何收起工具？</dt><dd>再次点击当前工具、点击关闭按钮或按 Esc 键。</dd></div>
                </dl>
            {:else if panel === 'guide'}
                {#await import('./Guide.svelte')}<p>正在加载图鉴…</p>{:then mod}<mod.default {section} />{:catch}<p>图鉴加载失败，请刷新重试。</p>{/await}
            {:else}
                {#await import('./Probe.svelte')}<p>正在加载验证面板…</p>{:then mod}<mod.default />{:catch}<p>验证面板加载失败，请刷新重试。</p>{/await}
            {/if}
        </div>
    {/key}
</dialog>

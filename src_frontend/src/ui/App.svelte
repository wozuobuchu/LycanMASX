<script lang="ts">
    import { onMount } from 'svelte';
    import mark from '../../assets/mark.svg?no-inline';
    import ridge from '../../assets/moonridge.svg?no-inline';
    import { roles } from '../data/roles';
    import { previewTemplateId, templates } from '../data/templates';
    import SidePanel from './SidePanel.svelte';
    import Icon from './Icon.svelte';
    import { panels, readRoute, routeHref, views, type Panel, type View } from './route';
    import './app.css';

    let route = $state(readRoute(location.hash));
    const navigation: View[] = ['lobby', 'table', 'replay'];
    const tools: Panel[] = ['help', 'guide', 'ai'];
    const template = templates[previewTemplateId];
    const roleNames = template.deck.map(([id]) => roles[id].name);
    const ruleLabels = [
        template.rules.revealEliminatedRoles ? '出局亮牌' : '出局不亮牌',
        template.rules.sheriff ? '有警长' : '无警长',
    ];
    const seats = Array.from({ length: template.players }, (_, index) => index);
    const midpoint = Math.ceil(seats.length / 2);
    const upperSeats = seats.slice(0, midpoint);
    const lowerSeats = seats.slice(midpoint).reverse();
    const configuredServer = import.meta.env.VITE_GAME_WS_URL;
    const server = configuredServer || (location.protocol === 'http:' ? 'ws://127.0.0.1:28471/ws/game' : '');
    onMount(() => {
        const update = () => {
            const previous = route.panel;
            route = readRoute(location.hash);
            if (previous && !route.panel) document.getElementById('tool-' + previous)?.focus({ preventScroll: true });
        };
        window.addEventListener('hashchange', update);
        return () => window.removeEventListener('hashchange', update);
    });
    function viewHref(view: View) {
        return routeHref(view, route.panel, route.section);
    }
    function closePanel() {
        location.hash = routeHref(route.view);
    }
</script>

{#snippet seatRow(numbers: number[])}
    <div class="seats">
        {#each numbers as seat (seat)}
            <div class="seat"><strong>{seat} 号席</strong><span>空座</span></div>
        {/each}
    </div>
{/snippet}

<svelte:window onkeydown={(event) => {
    if (event.key === 'Escape' && route.panel && !event.repeat && !event.defaultPrevented && !document.querySelector('dialog:modal')) {
        event.preventDefault();
        closePanel();
    }
}} />
<svelte:head><link rel="icon" href={mark} /></svelte:head>
<header class="masthead">
    <div class="header-inner">
        <a class="brand" href={viewHref('login')} aria-label="狼人杀 登录"><img src={mark} alt="" width="36" height="36" />狼人杀</a>
        <nav class="main-nav" aria-label="主导航">
            {#each navigation as item}
                <a href={viewHref(item)} aria-current={route.view === item ? 'page' : undefined}>{views[item]}</a>
            {/each}
        </nav>
    </div>
</header>
<main class="shell" class:with-panel={route.panel}>
    {#if route.view === 'login'}
        <section class="login-card">
            <div class="login-copy">
                <p class="kicker">静态预览</p>
                <h1>狼人杀</h1>
                <p class="intro">从{template.name}开始，查看牌桌、角色与房规。</p>
                <a class="primary" href={viewHref('lobby')}>预览大厅 <Icon name="forward" /></a>
                <div class="server-info"><span>游戏服务器</span><code>{server || '尚未配置'}</code></div>
            </div>
            <div class="artwork"><img src={ridge} alt="月光下的狼与松林" width="600" height="322" /></div>
        </section>
    {:else if route.view === 'lobby'}
        <section class="page-heading"><h1>游戏大厅</h1><p>选择一张牌桌，查看座位与本局配置。</p></section>
        <section class="room-card">
            <div class="artwork"><img src={ridge} alt="松林与月下狼影" width="600" height="322" /></div>
            <div class="room-copy">
                <p class="kicker">示例房间</p>
                <h2>{template.name}</h2>
                <p>{roleNames.join('、')}同桌。</p>
                <div class="specs">
                    <span>{template.players} 个座位</span>
                    {#each ruleLabels as label}<i></i><span>{label}</span>{/each}
                </div>
                <a class="primary" href={viewHref('table')}>查看牌桌 <Icon name="forward" /></a>
            </div>
        </section>
    {:else if route.view === 'table'}
        <section class="page-heading"><a class="back" href={viewHref('lobby')}><Icon name="back" /> 返回大厅</a><h1>{template.name}</h1><p>示例牌桌 · {template.players} 席 · {ruleLabels.join(' · ')}</p></section>
        <section class="table-layout" aria-label={template.players + ' 人座位预览'}>
            {@render seatRow(upperSeats)}
            <div class="felt"><img src={mark} alt="" /><strong>等待入座</strong><span>示例房间</span></div>
            {@render seatRow(lowerSeats)}
        </section>
    {:else}
        {#await import('./Replay.svelte')}<p>正在加载复盘…</p>{:then mod}<mod.default lobbyHref={viewHref('lobby')} />{:catch}<p>复盘加载失败，请刷新重试。</p>{/await}
    {/if}
</main>
<nav class="tool-rail" aria-label="侧栏工具">
    {#each tools as panel}
        <a id={'tool-' + panel} href={routeHref(route.view, route.panel === panel ? undefined : panel)}
            aria-label={panels[panel]} title={panels[panel]} aria-expanded={route.panel === panel}
            aria-controls={route.panel === panel ? 'tool-panel' : undefined}>
            <Icon name={panel} /><span>{panels[panel]}</span>
        </a>
    {/each}
</nav>
{#if route.panel}
    {#key route.panel}
        <SidePanel panel={route.panel} view={route.view} section={route.section} templateName={template.name} close={closePanel} />
    {/key}
{/if}

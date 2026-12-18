<script lang="ts">
    import { onMount, tick } from 'svelte';
    import mark from '../../assets/mark.svg?no-inline';
    import MirrorScene from './effects/MirrorScene.svelte';
    import Cover from './cover/Cover.svelte';
    import Login from './Login.svelte';
    import Directory from './Lobby.svelte';
    import { Session } from './session.svelte';
    import { storedIdentity } from '../protocol/servers';
    import SidePanel from './SidePanel.svelte';
    import Icon from './Icon.svelte';
    import { panels, readRoute, routeHref, views, type Panel, type View } from './route';
    import './app.css';

    let route = $state(readRoute(location.hash));
    const navigation: View[] = ['lobby', 'table', 'replay'];
    const tools: Panel[] = ['help', 'guide', 'ai'];
    let entered = $state(false);
    const session = new Session(view => {
        entered = true;
        location.hash = view === 'table' && route.view !== 'table' ? routeHref('table', undefined, undefined) : viewHref(view);
    });
    const auth = $derived(!session.online && route.view !== 'replay');
    const onCover = $derived(auth && route.view === 'login' && !entered);
    async function showLogin(open: boolean) {
        entered = open;
        if (!open && route.view !== 'login') {
            // A hashchange runs after tick(), so render the cover before restoring focus.
            route.view = 'login';
            location.hash = viewHref('login');
        }
        await tick();
        document.querySelector<HTMLElement>(open ? '.login-card select' : '#enter-game')?.focus({preventScroll:true});
    }
    const needsRoom = $derived(route.view === 'table' && session.bound === null && !session.connecting && !session.pendingRoom);
    const activeView = $derived(needsRoom && session.online ? 'lobby' : route.view);
    const roomTools = $derived(session.online && session.bound !== null && route.view !== 'replay');
    let dock: HTMLDivElement;
    let hovered = $state(false), pinned = $state(false);
    let restoreFocus = true;
    let fromCoverGuide = false;
    const toolsVisible = $derived(!roomTools || hovered || pinned || !!route.panel);
    $effect(() => {
        if (!roomTools) { hovered = false; pinned = false; }
    });

    function collapse(focus = true) {
        hovered = pinned = false;
        if (route.panel) {
            restoreFocus = focus;
            closePanel();
        } else if (focus) document.getElementById('tool-handle')?.focus({preventScroll:true});
    }
    function outside(event: PointerEvent) {
        if (roomTools && toolsVisible && !dock.contains(event.target as Node) && !document.querySelector('dialog:modal')) collapse(false);
    }
    function trackMouse(event: PointerEvent) {
        if (!roomTools || event.pointerType !== 'mouse') return;
        const inside = dock.contains(event.target as Node);
        if (inside && !(event.relatedTarget instanceof Node && dock.contains(event.relatedTarget))) hovered = true;
        else if (!inside) hovered = false;
    }
    onMount(() => {
        const update = async () => {
            const previous = route.panel;
            const next = readRoute(location.hash);
            if (session.online && session.bound !== null && (next.view === 'lobby' || next.view === 'login')) {
                session.notice = '当前仍在房间。如需返回大厅，请在房间管理中选择「离开房间」。';
                next.view = 'table';
                history.replaceState(history.state, '', routeHref(next.view, next.panel, next.section));
            }
            if (next.panel !== previous && next.panel) {
                fromCoverGuide = next.panel === 'guide' && document.activeElement?.id === 'cover-guide';
            }
            route = next;
            if (previous && !route.panel) {
                hovered = pinned = false;
                await tick();
                const trigger = roomTools ? 'tool-handle' : fromCoverGuide && onCover ? 'cover-guide' : 'tool-' + previous;
                if (restoreFocus) document.getElementById(trigger)?.focus({ preventScroll: true });
                fromCoverGuide = false;
                restoreFocus = true;
            }
        };
        window.addEventListener('hashchange', update);
        const endpoint = sessionStorage.getItem('lycan:server');
        if (endpoint && storedIdentity(endpoint) && !sessionStorage.getItem('lycan:paused:' + endpoint)) {
            entered = true;
            void session.login(endpoint);
        }
        const visibility = () => document.documentElement.style.setProperty('--motion-state', document.hidden ? 'paused' : 'running');
        visibility();
        document.addEventListener('visibilitychange', visibility);
        return () => { document.removeEventListener('visibilitychange', visibility); session.reset(); window.removeEventListener('hashchange', update); };
    });
    function viewHref(view: View) {
        return routeHref(view, route.panel, route.section);
    }
    function closePanel() {
        location.hash = routeHref(route.view, undefined, undefined);
    }
</script>

<svelte:window onpointerdown={outside} onpointerover={trackMouse} onkeydown={(event) => {
    if (event.key === 'Escape' && (route.panel || (roomTools && toolsVisible)) && !event.repeat && !event.defaultPrevented && !document.querySelector('dialog:modal')) {
        event.preventDefault();
        collapse();
    }
}} />
<svelte:head><link rel="icon" href={mark} /></svelte:head>
{#if session.bound !== null || route.panel === 'guide'}
    {#await import('../../assets/table/cards.svg?raw') then sheet}
        <!-- Shared by the table and guide, including details opened after going offline. -->
        <div id="role-emblem-sheet" hidden aria-hidden="true">{@html sheet.default}</div>
    {/await}
{/if}
{#if auth}
    <div class="auth-bg" class:dimmed={!onCover}><MirrorScene entering={!onCover} covered={!!route.panel}/></div>
{:else if session.online && activeView !== 'replay'}
    {#await import('./scenes/PrismBackdrop.svelte') then scene}
        <scene.default day={session.pair?.room.current_game?.day} night={session.pair?.room.current_game?.night} subtle={activeView !== 'table'} covered={!!route.panel}/>
    {:catch}
        <!-- The table also has a solid fallback when the decorative chunk is offline. -->
    {/await}
{/if}
<header class="masthead" class:auth>
    <div class="header-inner">
        <a class="brand" href={viewHref(session.online ? 'lobby' : 'login')} aria-label={session.online ? '狼人杀 大厅' : '狼人杀 登录'}><img src={mark} alt="" width="36" height="36" />狼人杀</a>
        <nav class="main-nav" aria-label="主导航">
            {#each navigation as item}
                <a href={viewHref(item)} aria-current={activeView === item ? 'page' : undefined}>{views[item]}</a>
            {/each}
        </nav>
    </div>
</header>
<main class="shell" class:cover-page={onCover} class:at-table={activeView === 'table'}>
    {#if !onCover && session.notice}<div class="game-notice" role="status">{session.notice}</div>{/if}
    {#if session.managementStatus}<div class="game-notice" role="status">{session.managementStatus}</div>{/if}
    {#if session.pendingRoom}<p class="loading" role="status">正在恢复房间</p>{/if}
    {#if session.gap}<p class="game-notice">本机录像有缺口</p>{/if}
    {#if session.recoveryError}<p class="game-notice">历史补取未完成 <button onclick={() => session.client?.recover()}>重新补取</button></p>{/if}
    {#if needsRoom}
        <p class="game-notice" role="status">请先在大厅创建或加入房间，再进入牌桌。</p>
    {/if}
    {#if route.view === 'replay'}
        {#await import('./Replay.svelte')}
            <p role="status" class="loading">正在加载复盘…</p>
        {:then mod}
            <mod.default inRoom={session.bound !== null} backHref={viewHref(session.bound !== null ? 'table' : 'lobby')} />
        {:catch}
            <p class="game-notice" role="alert">复盘页面加载失败，请刷新重试。</p>
        {/await}
    {:else if !session.online}
        {#if onCover}
            <Cover enter={() => showLogin(true)}/>
        {:else}
            <Login {session} back={() => showLogin(false)}/>
        {/if}
    {:else if session.bound !== null}
        {#if session.pair}
            {#await import('./GameTable.svelte')}
                <p role="status" class="loading">正在加载牌桌…</p>
            {:then mod}
                {#key session.endpoint + '/' + session.bound}<mod.default {session} pair={session.pair} />{/key}
            {:catch}
                <p class="game-notice" role="alert">牌桌加载失败，请刷新重试。</p>
            {/await}
        {:else}<p class="loading" role="status">已进入房间 {session.bound}，正在接收座位信息。</p>{/if}
    {:else}<Directory {session}/>{/if}
</main>
<div bind:this={dock} class:room-dock={roomTools}>
{#if roomTools}
    <button id="tool-handle" aria-label="侧栏工具" aria-controls="tool-rail" aria-expanded={toolsVisible}
        onclick={()=>{if (pinned || route.panel) collapse(); else pinned=true;}}></button>
{/if}
<nav id="tool-rail" class="tool-rail" aria-label="侧栏工具" hidden={!toolsVisible}
    onfocusin={()=>{if (roomTools) pinned=true;}}>
    {#each tools as panel}
        <a id={'tool-' + panel} href={routeHref(route.view, route.panel === panel ? undefined : panel, undefined)}
            aria-label={panels[panel]} title={panels[panel]} aria-expanded={route.panel === panel}
            aria-controls={route.panel === panel ? 'tool-panel' : undefined}>
            <Icon name={panel} /><span>{panels[panel]}</span>
        </a>
    {/each}
</nav>
{#if route.panel}
    {#key route.panel}
        <SidePanel {session} panel={route.panel} view={route.view} section={route.section} close={closePanel} />
    {/key}
{/if}
</div>

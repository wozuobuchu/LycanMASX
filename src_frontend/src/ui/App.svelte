<script lang="ts">
    import { defaultText as base } from '../i18n/index.ts';
    import Caption from './components/Caption.svelte';
    import LanguagePicker from './LanguagePicker.svelte';
    import { watchLanguage, t, uiError } from '../i18n/ui.ts';
    import { watchScrolling } from './scrolling';
    import { onMount, tick } from 'svelte';
    import mark from '../../assets/mark.svg?no-inline';
    import MirrorScene from './effects/MirrorScene.svelte';
    import Cover from './cover/Cover.svelte';
    import Login from './Login.svelte';
    import { managementKeys, reason } from './session-errors';
    import Confirmation from './Confirmation.svelte';
    import { Overlays, provideOverlays, provideConfirm } from './overlays';
    import { HumanSession } from './session.svelte';
    import { FRONTEND_VERSION } from '../data/version';
    import { sessionItem, storedIdentity } from '../protocol/servers';
    import Notice from './Notice.svelte';
    import SidePanel from './SidePanel.svelte';
    import Icon from './Icon.svelte';
    import { panels, readRoute, routeHref, views, type GuideSection, type Panel, type View } from './route';
    import './app.css';
    import './navigation.css';

    let confirmation:Confirmation;
    provideConfirm(message=>confirmation.ask(message));
    onMount(watchLanguage);
    onMount(watchScrolling);
    // LANG shares the active tool slot but has no deep link of its own.
    type Screen = {view:View; panel:Panel | 'language' | undefined; section:GuideSection};
    let route = $state<Screen>(readRoute(location.hash));
    const sidePanel = $derived(route.panel === 'language' ? undefined : route.panel);
    const navigation: View[] = ['lobby', 'table', 'replay'];
    const tools: Panel[] = ['help', 'guide', 'ai'];
    let entered = $state(false);
    const session = new HumanSession(view => {
        entered = true;
        location.hash = view === 'table' && route.view !== 'table' ? routeHref('table', undefined, undefined) : viewHref(view);
    });
    const auth = $derived(!session.game.online && route.view !== 'replay');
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
    const needsRoom = $derived(route.view === 'table' && session.game.bound === null && !session.game.connecting && !session.game.pendingRoom);
    const activeView = $derived(needsRoom && session.game.online ? 'lobby' : route.view);
    const roomTools = $derived(session.game.online && session.game.bound !== null && route.view !== 'replay');
    let dock: HTMLDivElement;
    let hovered = $state(false), pinned = $state(false);
    let restoreFocus = true;
    const toolsVisible = $derived(hovered || pinned || !!route.panel);

    let previewTimer: number | undefined;
    function cancelPreview() {
        window.clearTimeout(previewTimer);
        previewTimer = undefined;
    }
    async function openTools() {
        cancelPreview();
        pinned = true;
        await tick();
        document.getElementById('tool-help')?.focus({preventScroll:true});
    }
    function setLanguageOpen(open:boolean) {
        // Drop the old panel and its section together, without collapsing the rail on hashchange.
        if (open && sidePanel) history.pushState(history.state, '', routeHref(route.view));
        pinned = true;
        route.panel = open ? 'language' : undefined;
        route.section = 'roles';
    }
    async function collapse(focus = true) {
        cancelPreview();
        hovered = pinned = false;
        if (route.panel === 'language') route.panel = undefined;
        if (sidePanel) {
            restoreFocus = focus;
            closePanel();
        } else if (focus) {
            await tick();
            document.getElementById('tool-handle')?.focus({preventScroll:true});
        }
    }
    const overlays = provideOverlays(new Overlays());
    $effect(() => {
        if (toolsVisible) return overlays.show('tools',{
            element:dock,
            escape:restoreFocus => void collapse(restoreFocus && (pinned || !!route.panel)),
            outside:target => {
                if (!(target instanceof Element && target.closest('.main-nav'))) void collapse(false);
            },
        });
    });
    function leaveDock() {
        cancelPreview();
        hovered = false;
    }
    function preview(event: PointerEvent) {
        if (event.pointerType === 'mouse' && !toolsVisible && previewTimer === undefined && !event.buttons && innerWidth > 700) {
            // Give a click on the handle time to finish before replacing its hit area.
            previewTimer = window.setTimeout(() => { hovered = true; }, 240);
        }
    }
    onMount(() => {
        const update = async () => {
            const previous = route.panel;
            const next = readRoute(location.hash);
            if (session.game.online && session.game.bound !== null && (next.view === 'lobby' || next.view === 'login')) {
                session.game.issue = uiError('stillInARoomChoose');
                next.view = 'table';
                history.replaceState(history.state, '', routeHref(next.view, next.panel, next.section));
            }
            route = next;
            if (previous && !route.panel) {
                hovered = pinned = false;
                await tick();
                if (restoreFocus) document.getElementById('tool-handle')?.focus({ preventScroll: true });
                restoreFocus = true;
            }
        };
        window.addEventListener('hashchange', update);
        const endpoint = sessionItem('lycan:server');
        if (endpoint && storedIdentity(endpoint) && !sessionItem('lycan:paused:' + endpoint)) {
            entered = true;
            void session.game.login(endpoint);
        }
        const visibility = () => document.documentElement.style.setProperty('--motion-state', document.hidden ? 'paused' : 'running');
        visibility();
        document.addEventListener('visibilitychange', visibility);
        return () => { cancelPreview(); document.removeEventListener('visibilitychange', visibility); session.game.reset(); window.removeEventListener('hashchange', update); };
    });
    function viewHref(view: View) {
        return routeHref(view, sidePanel, route.section);
    }
    function closePanel() {
        location.hash = routeHref(route.view, undefined, undefined);
    }
</script>

<Confirmation bind:this={confirmation}/>
<svelte:window onblur={leaveDock}
    onpointerdown={event=>{cancelPreview();overlays.pointer(event);}}
    onkeydown={event=>{cancelPreview();overlays.key(event);}} />
<svelte:head><link rel="icon" href={mark} /></svelte:head>
{#if session.game.bound !== null || route.panel === 'guide'}
    {#await import('../../assets/table/cards.svg?raw') then sheet}
        <!-- Shared by the table and guide, including details opened after going offline. -->
        <div id="role-emblem-sheet" hidden aria-hidden="true">{@html sheet.default}</div>
    {/await}
{/if}
{#if auth}
    <div class="auth-bg"><MirrorScene entering={!onCover} covered={!!route.panel}/></div>
{:else}
    {#await import('./scenes/PrismBackdrop.svelte') then scene}
        <scene.default day={session.game.pair?.room.current_game?.day} night={session.game.pair?.room.current_game?.night} subtle={activeView !== 'table'} covered={!!route.panel}/>
    {:catch}
        <!-- Keep the solid backdrop when the decorative chunk is offline. -->
    {/await}
{/if}
<header class="masthead">
    <div class="header-inner">
        <a class="brand" href={viewHref(session.game.online ? 'lobby' : 'login')} aria-label={session.game.online ? t('werewolfLobby') : t('werewolfSignIn')}><img src={mark} alt="" width="36" height="36" /><Caption id="gameTitle"/></a>
        <nav class="main-nav framed-tabs" aria-label={t('mainNavigation')}>
            {#each navigation as item}
                <a href={viewHref(item)} aria-current={activeView === item ? 'page' : undefined}>{views[item]}</a>
            {/each}
        </nav>
        <small class="client-version">{FRONTEND_VERSION}</small>
    </div>
</header>
<main class={['shell', { 'cover-page': auth, 'at-table': activeView === 'table' }]}>
    <div class="notice-stack">
        {#if !onCover && session.game.issue}<Notice onclose={()=>session.game.issue=undefined}><Caption value={session.notice} sample={reason(session.game.issue,base)} wrap/></Notice>{/if}
        {#if managementKeys[session.game.management.state]}{#key session.game.management.state}<Notice><Caption id={managementKeys[session.game.management.state]!} wrap/></Notice>{/key}{/if}
        {#if session.game.gap}<Notice><Caption id="localRecordingIncomplete" wrap/></Notice>{/if}
        {#if session.game.recoveryError}<Notice><Caption id="historySyncIncomplete" wrap/><button onclick={() => session.game.client?.recover()}><Caption id="retry"/></button></Notice>{/if}
        {#if needsRoom}<Notice><Caption id="createOrJoinARoom" wrap/></Notice>{/if}
    </div>
    {#if session.game.pendingRoom}<p class="loading" role="status">{t('restoringRoom')}</p>{/if}
    {#if route.view === 'replay'}
        {#await import('./Replay.svelte')}
            <p role="status" class="loading">{t('loadingReplay')}</p>
        {:then mod}
            <mod.default inRoom={session.game.bound !== null} backHref={viewHref(session.game.bound !== null ? 'table' : 'lobby')} />
        {:catch}
            <p class="game-notice" role="alert">{t('replayFailedToLoadRefresh')}</p>
        {/await}
    {:else if !session.game.online}
        <Cover active={onCover} enter={() => showLogin(true)}/>
        {#if !onCover}
            <Login session={session.game} back={() => showLogin(false)}/>
        {/if}
    {:else if session.game.bound !== null}
        {#if session.game.pair}
            {#await import('./GameTable.svelte')}
                <p role="status" class="loading">{t('loadingTable')}</p>
            {:then mod}
                {#key session.game.endpoint + '/' + session.game.bound}<mod.default {session} pair={session.game.pair} />{/key}
            {:catch}
                <p class="game-notice" role="alert">{t('tableFailedToLoadRefresh')}</p>
            {/await}
        {:else}<p class="loading" role="status">{t('joinedRoomLoadingSeats', {room:session.game.bound})}</p>{/if}
    {:else}
        {#await import('./Lobby.svelte')}
            <p role="status" class="loading">{t('loadingLobby')}</p>
        {:then mod}
            <mod.default {session}/>
        {:catch}
            <p class="game-notice" role="alert">{t('lobbyFailedToLoadRefresh')}</p>
        {/await}
    {/if}
</main>
<div role="group" bind:this={dock} class={['room-dock', { 'in-room': roomTools }]} onpointerleave={leaveDock}>
    <button class="edge-tab" id="tool-handle" aria-label={t('sidebarTools')} aria-controls="tool-rail" aria-expanded={toolsVisible}
        hidden={toolsVisible} onpointermove={preview} onclick={openTools}>
        <svg viewBox="0 0 28 28" aria-hidden="true" fill="none" stroke="currentColor">
            <path d="M14 1 26 13 14 27 2 13Z M2 13 14 9 26 13 14 18Z M14 1V9M14 18V27"/>
            <path fill="currentColor" d="M14 11 20 13 14 16 8 13Z"/>
        </svg>{t('tools')}</button>
<nav id="tool-rail" class="tool-rail" aria-label={t('sidebarTools')} hidden={!toolsVisible}
    onfocusin={()=>{pinned=true;}}>
    <button class="tool-fold" aria-label={t('hideTools')} aria-controls="tool-rail" onclick={()=>collapse()}>
        <Icon name="back"/><span><Caption id="hide"/></span>
    </button>
    {#each tools as panel}
        <a class="tool-item" id={'tool-' + panel} href={routeHref(route.view, route.panel === panel ? undefined : panel, undefined)}
            aria-label={panels[panel]} title={panels[panel]} aria-expanded={route.panel === panel}
            aria-controls={route.panel === panel ? 'tool-panel' : undefined}>
            <Icon name={panel} /><span>{panels[panel]}</span>
        </a>
    {/each}
    {#if toolsVisible}<LanguagePicker bind:open={()=>route.panel === 'language', setLanguageOpen} />{/if}
</nav>
{#if sidePanel}
    {#key sidePanel}
        <SidePanel session={session.game} panel={sidePanel} view={route.view} section={route.section} close={closePanel} />
    {/key}
{/if}
</div>

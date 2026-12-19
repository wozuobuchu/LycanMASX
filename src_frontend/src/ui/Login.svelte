<script lang="ts">
    import { FRONTEND_VERSION } from '../data/version';
    import { fade } from 'svelte/transition';
    import { bytes, isId, localId } from '../protocol/messages';
    import { serverAddress, storedIdentity } from '../protocol/servers';
    import { Session, reason } from './session.svelte';
    import AvatarPicker from './AvatarPicker.svelte';
    import Icon from './Icon.svelte';
    import Logotype from './cover/Logotype.svelte';
    let {session, back}: {session: Session; back: () => void} = $props();
    const https = location.protocol === 'https:';
    const configured = import.meta.env.VITE_GAME_WS_URL || (https ? 'wss://' + location.hostname + '/ws/game' : 'ws://127.0.0.1:28471/ws/game');
    function parts(value: string) {
        try {
            const url = new URL(value);
            if (!['ws:', 'wss:'].includes(url.protocol) || url.username || url.password) throw new Error();
            return {host:url.hostname, secure:https || url.protocol === 'wss:', port:url.port || (url.protocol === 'wss:' || https ? '443' : '80')};
        } catch { return {host:'', port:https ? '443' : '28471', secure:https}; }
    }
    const last = sessionStorage.getItem('lycan:server') || configured;
    const initial = parts(last);
    let custom = $state(last !== configured);
    let host = $state(initial.host), port = $state(initial.port), secure = $state(initial.secure);
    let name = $state('');
    let admin = $state(false), bot = $state(false), avatar = $state<number | undefined>(undefined);
    let userId = $state(''), token = $state('');
    let manual = $state(false);
    let parsed = $derived.by(() => {
        try { return {url:serverAddress(host, port, secure), error:''}; }
        catch (e) { return {url:'', error:reason(e)}; }
    });
    let saved = $derived.by(() => { void session.online; void session.notice; return parsed.url ? storedIdentity(parsed.url) : null; });
    function select(value: boolean) {
        session.reset();
        custom = value;
        if (!value) { const defaults = parts(configured); host = defaults.host; port = defaults.port; secure = defaults.secure; }
    }
    function changed() { if (session.client) session.reset(); }
    async function restore() {
        if (!parsed.url || !isId(userId) || !/^[a-f0-9]{64}$/.test(token)) return;
        manual = true;
        const identity = saved?.user_id === userId && saved.token === token ? saved : {user_id:userId, token, recordingKey:localId()};
        await session.login(parsed.url, undefined, false, identity);
        if (session.online) token = '';
    }
</script>
<div class="login-plane" transition:fade={{duration:matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 320}}>
<section class="login-card">
    <div class="login-title">
        <h1 aria-label="狼人杀"><Logotype/></h1>
        <span aria-hidden="true">LOGIN</span>
        <button class="back" aria-label="返回封面" onclick={back} disabled={session.connecting}><Icon name="back"/></button>
    </div>
    <form class="game-form" onsubmit={e => {e.preventDefault(); manual = false; if (parsed.url) void session.login(parsed.url, saved ? undefined : {display_name:name, admin:admin || undefined, bot:bot || undefined, avatar});}}>
        <label>游戏服务器<select value={custom ? 'custom' : 'default'} onchange={e => select(e.currentTarget.value === 'custom')}>
            <option value="default">默认服务器</option><option value="custom">自定义服务器</option></select></label>
        {#if custom}
            <label>服务器地址<input bind:value={host} oninput={changed} autocomplete="off" placeholder="IP 地址或域名" /></label>
            <div class="game-row"><label>端口<input bind:value={port} oninput={changed} inputmode="numeric" /></label>
                <label>连接协议<select bind:value={secure} disabled={https} onchange={changed}><option value={false}>WS</option><option value={true}>WSS</option></select></label></div>
        {/if}
        <small class:invalid={!parsed.url}>{parsed.url || parsed.error}</small>
        {#if saved}<p>已保存身份 <code>{saved.user_id}</code></p>
        {:else}
            <div class="nickname">
                <label>昵称<input bind:value={name} autocomplete="nickname" placeholder="输入昵称" /></label>
                <small class:invalid={bytes(name)>16}>{bytes(name)} / 16 字节</small>
            </div>
            <AvatarPicker bind:avatar {bot}/>
            <details class="advanced-registration">
                <summary>高级注册选项</summary>
                <div class="registration-flags">
                    <label class="check"><input type="checkbox" bind:checked={admin}/>注册为管理员</label>
                    <label class="check"><input type="checkbox" bind:checked={bot}/>注册为 Bot</label>
                </div>
            </details>
        {/if}
        <button class="submit" aria-busy={!manual && !!session.sending.login} disabled={!parsed.url || session.connecting || (!saved && (!name || bytes(name)>16))}>
            {saved ? '恢复登录' : '注册并进入大厅'}</button>
    </form>
    <details class="credentials"><summary>使用已有身份凭据</summary><form class="game-form" onsubmit={e => {e.preventDefault(); restore();}}>
        <label>用户 ID<input bind:value={userId} inputmode="numeric" /></label>
        <label>身份令牌<input type="password" bind:value={token} autocomplete="off" /></label>
        <button class="submit" disabled={!parsed.url || session.connecting || !isId(userId) || !/^[a-f0-9]{64}$/.test(token)} aria-busy={manual && !!session.sending.login}>使用凭据登录</button>
    </form></details>
</section>
<small class="login-version">{FRONTEND_VERSION}</small>
</div>

<style>
    .login-plane {
        position:absolute; inset:0; overflow:auto; overscroll-behavior:contain;
        display:flex; flex-direction:column; padding:14px max(14px,var(--gutter));
    }
    .login-plane:global([inert]) {pointer-events:none;}
    .login-card {
        width:min(100%,428px); flex:none; margin:auto; padding:22px clamp(18px,3vw,34px) 14px;
        color:#f4faf8; --muted:#c9dcdd; --field:#10263199; --line:#c6e5e552;
        border:1px solid #b1d1d561; border-block-color:#e7ffffc7;
        background:var(--dots),linear-gradient(152deg,transparent 22%,#defff918 22.2%,transparent 38%),
            linear-gradient(112deg,#d3eeed16,transparent 41% 81%,#9cd2ce0e 81.2%),
            linear-gradient(135deg,#36525cd9,#1c323bea 58%,#27434de0);
        box-shadow:0 15px 44px #0e1d284a,inset 0 0 30px #daffff0a;
    }
    .login-title {display:flex; align-items:center; gap:14px;}
    h1 {width:104px;}
    .login-title span {font:12px Georgia,serif; letter-spacing:.22em;}
    .back {
        display:grid; place-items:center; width:44px; height:44px; margin-left:auto; padding:0;
        border:1px solid #d5f3f47a; background:#dffafa0d; color:var(--ink);
    }
    @supports (corner-shape:bevel) {
        .back {corner-shape:bevel; border-radius:9px 0;}
    }
    .back :global(svg) {width:24px; height:24px;}
    .back:enabled:is(:hover,:focus-visible) {color:#203c47; background:#d5eae9; border-color:#efffff;}
    .game-form {gap:10px; margin-top:16px;}
    .game-form label {gap:5px; font-weight:500;}
    .game-form :is(select,input:not([type=checkbox])) {font-size:16px; padding-inline:12px;}
    .game-form :is(select,input:not([type=checkbox])):focus-visible {outline:1px solid #e4fffe; outline-offset:-1px;}
    input::placeholder {color:#abc2c5;}
    option {background:#243e48;}
    .game-form small {font-size:12px; text-align:right; margin-top:-6px;}
    .game-form small.invalid {color:#ffc4ce;}
    .nickname {position:relative;}
    .nickname small {position:absolute; right:0; top:2px; margin:0;}
    .submit {
        min-height:48px; border:1px solid #e8fffeab; color:#17333e; font-size:16px; letter-spacing:.14em;
        background:linear-gradient(112deg,#fff7,transparent 25% 66%,#fff5),#d3e7e6;
    }
    .submit:disabled {opacity:1; color:#395660; background:#b6cdcf; border-color:transparent;}
    .submit:enabled:hover {background-color:#f8ffff;}
    summary {
        display:flex; align-items:center; gap:10px; cursor:pointer; min-height:44px;
        color:var(--ink); font-size:14px; list-style:none;
    }
    summary::-webkit-details-marker {display:none;}
    summary::before {content:''; width:6px; height:6px; border:solid currentColor; border-width:1px 1px 0 0; rotate:45deg;}
    details[open] summary::before {rotate:135deg;}
    summary:hover {color:#fff; text-decoration:underline; text-underline-offset:4px;}
    .credentials {margin-top:6px;}
    .credentials .game-form {margin:4px 0 10px;}
    .advanced-registration {margin-top:-8px;}
    .registration-flags {display:flex; flex-wrap:wrap; gap:0 18px;}
    .registration-flags label {min-height:44px; cursor:pointer;}
    .login-version {
        flex:none; margin-top:14px; text-align:center; color:var(--ink); font:11px var(--latin);
        text-shadow:0 1px 4px #142831; letter-spacing:.18em;
    }
    @media(max-width:980px), (max-aspect-ratio:6/5) {
        .login-plane {padding-top:clamp(12px,calc(100dvh - var(--header-height) - 516px),min(42vw,31dvh));}
        .login-card {padding-block:14px 8px;}
    }
    @media(max-height:680px) {
        .login-plane {padding-block:clamp(10px,calc(100dvh - var(--header-height) - 465px),26vw) 10px;}
        .login-card {padding-block:10px 6px;}
        .game-form {gap:8px; margin-top:10px;}
        .login-version {display:none;}
    }
    @media(max-aspect-ratio:4/5) and (min-height:540px) and (max-height:680px) {
        .login-plane {padding-top:clamp(32vw,calc(100dvh - var(--header-height) - 465px),44vw);}
    }
    @media(max-width:380px) {
        .login-title {gap:8px;}
        h1 {width:86px;}
        .login-title span {font-size:10px;}
    }
</style>

<script lang="ts">
    import { FRONTEND_VERSION } from '../data/version';
    import { fade } from 'svelte/transition';
    import { bytes, isId, localId } from '../protocol/messages';
    import { serverAddress, storedIdentity } from '../protocol/servers';
    import { Session, reason } from './session.svelte';
    import AvatarPicker from './AvatarPicker.svelte';
    import SectionTitle from './components/SectionTitle.svelte';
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
<div class="login-plane" transition:fade={{duration:matchMedia('(prefers-reduced-motion:reduce)').matches ? 0 : 265}}>
<section class="login-card">
    <div class="login-copy">
        <div class="login-title">
            <SectionTitle level="h1" title="狼人杀" english="LOGIN"/>
            <button aria-label="返回封面" title="返回封面" class="close" onclick={back} disabled={session.connecting}>↩</button>
        </div>
        <form class="game-form" onsubmit={e => {e.preventDefault(); manual = false; if (parsed.url) void session.login(parsed.url, saved ? undefined : {display_name:name, admin:admin || undefined, bot:bot || undefined, avatar});}}>
            <label>游戏服务器<select value={custom ? 'custom' : 'default'} onchange={e => select(e.currentTarget.value === 'custom')}>
                <option value="default">默认服务器</option><option value="custom">自定义服务器</option></select></label>
            {#if custom}
                <label>服务器地址<input bind:value={host} oninput={changed} autocomplete="off" placeholder="IP 地址或域名" /></label>
                <div class="game-row"><label>端口<input bind:value={port} oninput={changed} inputmode="numeric" /></label>
                    <label>连接协议<select bind:value={secure} disabled={https} onchange={changed}><option value={false}>WS</option><option value={true}>WSS</option></select></label></div>
            {/if}
            <small>{parsed.url || parsed.error}</small>
            {#if saved}<p>已保存身份 <code>{saved.user_id}</code></p>
            {:else}<label>昵称<input bind:value={name} autocomplete="nickname" /></label><small>{bytes(name)} / 16 字节</small>
                <AvatarPicker bind:avatar {bot}/>
                <details class="advanced-registration">
                    <summary>高级注册选项</summary>
                    <div class="registration-flags">
                        <label class="check"><input type="checkbox" bind:checked={admin}/>注册为管理员</label>
                        <label class="check"><input type="checkbox" bind:checked={bot}/>注册为 Bot</label>
                    </div>
                </details>
            {/if}
            <button class="primary cut" aria-busy={!manual && !!session.sending.login} disabled={!parsed.url || session.connecting || (!saved && (!name || bytes(name)>16))}>
                {saved ? '恢复登录' : '注册并进入大厅'}</button>
        </form>
        <details class="credentials"><summary>使用已有身份凭据</summary><form class="game-form" onsubmit={e => {e.preventDefault(); restore();}}>
            <label>用户 ID<input bind:value={userId} inputmode="numeric" /></label>
            <label>身份令牌<input type="password" bind:value={token} autocomplete="off" /></label>
            <button class="cut" disabled={!parsed.url || session.connecting || !isId(userId) || !/^[a-f0-9]{64}$/.test(token)} aria-busy={manual && !!session.sending.login}>使用凭据登录</button>
        </form></details>
    </div>
</section>
<small class="login-version">{FRONTEND_VERSION}</small>
</div>

<style>
    .login-plane {
        position:absolute; inset:0; overflow:auto; overscroll-behavior:contain;
        display:flex; flex-direction:column; padding:16px max(14px, var(--gutter)); will-change:opacity;
    }
    .login-plane:global([inert]) {pointer-events:none;}
    .login-title {display:flex; align-items:center; justify-content:space-between; gap:4px;}
    .login-card {
        width:min(100%,432px); margin:auto; padding:clamp(16px,3vw,32px); border-block:1px solid var(--control-line);
        background:var(--veil),linear-gradient(115deg,#26363eeb,#101924ed 55%,#111e27e6);
        box-shadow:0 14px 50px #0005; position:relative;
    }
    .login-card::before, .login-card::after {content:''; position:absolute; inset:-1px auto auto 0; width:52px; height:3px; background:var(--accent);}
    .login-card::after {inset:auto 0 -1px auto; background:var(--pink);}
    .login-copy {min-width:0;}
    .game-form {gap:10px;}
    .game-form small {font:12px var(--latin); text-align:right; margin-top:-6px;}
    .game-form .cut {justify-self:stretch; width:100%;}
    summary {cursor:pointer; color:var(--muted);}
    summary:hover {color:var(--accent);}
    .login-card,.login-version {flex:none;}
    .login-version { margin-top: auto; padding-top: 16px; text-align: center; color: var(--muted); font-size: 12px; }
    .advanced-registration summary { cursor: pointer; color: var(--muted); font-size: 14px; padding-block: 6px; }
    .registration-flags { display: flex; flex-wrap: wrap; gap: 8px 18px; padding-block: 6px; }
</style>

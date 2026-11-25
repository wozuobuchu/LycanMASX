<script lang="ts">
    import { bytes, isId, localId } from '../protocol/messages';
    import { serverAddress, storedIdentity } from '../protocol/servers';
    import { Session, reason } from './session.svelte';
    import { avatarsById, playerAvatarHref } from '../data/game-art';
    import ridge from '../../assets/moonridge.svg?no-inline';
    let {session}: {session: Session} = $props();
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
<section class="login-card">
    <div class="login-copy">
        <h1>狼人杀</h1>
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
                <label for="registration-avatar">头像</label>
                <div class="avatar-choice"><select id="registration-avatar" bind:value={avatar}>
                    <option value={undefined}>自动</option>
                    {#each avatarsById as animal, index}<option value={index}>{animal[1]}</option>{/each}
                </select>{#if avatar !== undefined}<svg viewBox="0 0 64 64" aria-hidden="true"><use href={playerAvatarHref('', avatar)}/></svg>{/if}</div>
                <div class="registration-flags">
                    <label><input type="checkbox" bind:checked={admin}/>注册为管理员</label>
                    <label><input type="checkbox" bind:checked={bot}/>注册为 Bot</label>
                </div>
            {/if}
            <button class="primary" aria-busy={!manual && !!session.sending.login} disabled={!parsed.url || session.connecting || (!saved && (!name || bytes(name)>16))}>
                {saved ? '恢复登录' : '注册并进入大厅'}</button>
        </form>
        <details class="credentials"><summary>使用已有身份凭据</summary><form class="game-form" onsubmit={e => {e.preventDefault(); restore();}}>
            <label>用户 ID<input bind:value={userId} inputmode="numeric" /></label>
            <label>身份令牌<input type="password" bind:value={token} autocomplete="off" /></label>
            <button disabled={!parsed.url || session.connecting || !isId(userId) || !/^[a-f0-9]{64}$/.test(token)} aria-busy={manual && !!session.sending.login}>使用凭据登录</button>
        </form></details>
    </div>
    <div class="artwork"><img src={ridge} alt="月光下的狼与松林" width="600" height="322" /></div>
</section>

<style>
    .avatar-choice, .registration-flags, .registration-flags label { display: flex; align-items: center; gap: 8px; }
    .avatar-choice select { flex: 1; }
    .avatar-choice svg { width: 38px; height: 38px; align-self: end; }
    .registration-flags { flex-wrap: wrap; gap: 8px 18px; }
</style>

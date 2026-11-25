<script lang="ts">
    import { onDestroy } from 'svelte';
    import { providers, type Provider, type ProbeResult } from '../ai/providers';
    import InfoCells from './InfoCells.svelte';

    let provider = $state<Provider>('deepseek');
    let model = $state<string>(providers.deepseek.model);
    let apiKey = $state('');
    let pending = $state(false);
    let result = $state<ProbeResult>();
    let worker: Worker | undefined;

    function stop() {
        worker?.terminate();
        worker = undefined;
        pending = false;
        apiKey = '';
    }

    function chooseProvider(next: Provider) {
        stop();
        provider = next;
        model = providers[next].model;
        result = undefined;
    }

    function run(event: SubmitEvent) {
        event.preventDefault();
        if (pending || !apiKey.trim() || !model.trim()) return;
        pending = true;
        result = undefined;
        try {
            worker = new Worker(new URL('../ai/probe.worker.ts', import.meta.url), { type: 'module' });
            worker.onmessage = (event: MessageEvent<ProbeResult>) => {
                result = event.data;
                stop();
            };
            worker.onerror = () => {
                result = { passed: false, detail: '验证模块加载失败' };
                stop();
            };
            worker.postMessage({ provider, model: model.trim(), apiKey: apiKey.trim() });
            apiKey = '';
        } catch {
            result = { passed: false, detail: '浏览器无法启动验证模块' };
            stop();
        }
    }

    onDestroy(stop);
</script>

<p class="subtle">从当前浏览器发送一次工具调用。密钥仅用于所选厂商，本页临时使用。</p>
<form class="probe-form" onsubmit={run}>
    <div class="field"><label for="probe-provider">厂商</label>
        <select id="probe-provider" value={provider} onchange={(event) => chooseProvider(event.currentTarget.value as Provider)}>
            {#each Object.entries(providers) as [id, info]}<option value={id}>{info.name}</option>{/each}
        </select>
    </div>
    <label>模型 ID<input bind:value={model} disabled={pending} oninput={() => result = undefined} required placeholder="填写模型 ID" /></label>
    <label>临时 API Key<input type="password" bind:value={apiKey} disabled={pending} required autocomplete="off" spellcheck="false" /></label>
    <div class="destination"><span>请求目的地</span><code>{providers[provider].endpoint}</code></div>
    <button class="primary" type="submit" disabled={pending || !model.trim() || !apiKey.trim()}>{pending ? '正在验证…' : '测试直连'}</button>
    <div class="probe-result" role="status" data-state={result ? (result.passed ? 'passed' : 'failed') : 'idle'}>
        {#if result?.status}<InfoCells label="验证结果" items={[result.detail, 'HTTP ' + result.status]} />
        {:else if result}{result.detail}{/if}
    </div>
</form>

// Explicit live acceptance only. The regular test and build commands never read keys.
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const credentials = join(root, 'apikey');
const { values: { provider: selected, parallel } } = parseArgs({ options: { provider: { type: 'string' }, parallel: {type:'boolean', default:false} } });
const cases = [
    { id: 'deepseek', model: 'deepseek-flash', endpoint: 'https://api.deepseek.com/chat/completions', effort: 'off' },
    { id: 'openai', model: 'gpt-6.2-sol', endpoint: 'https://api.openai.com/v1/responses', effort: 'low' },
    ...['off', 'on'].map(effort => ({ id: 'qwen', model: 'qwen3.8-flash',
        endpoint: 'https://maas.qianwenaiapi.com/compatible-mode/v1/chat/completions', effort, keyFile: 'testkey_qwen.txt' })),
    ...['off', 'on'].map(effort => ({ id: 'xiaomi', model: 'mimo-v2.6-flash',
        endpoint: 'https://api.xiaomimimo.com/v1/chat/completions', effort, keyFile: 'testkey_xiaomi.txt' })),
];
// Keep the original two-provider run unless another provider is explicitly requested.
const providers = cases.filter(({id}) => selected === undefined ? parallel || ['deepseek', 'openai'].includes(id) : id === selected);
assert.ok(providers.length, 'Use --provider xiaomi, qwen, deepseek or openai');
const files = await readdir(credentials, { withFileTypes: true });
const server = await createServer({ root, logLevel: 'error', server: { host: '127.0.0.1', port: 0, strictPort: true, open: false } });
let browser;
let failed = false;
try {
    await server.listen();
    const origin = server.resolvedUrls.local[0];
    for (const entry of files) {
        assert.ok(entry.isFile(), 'Expected regular local credential files');
        const name = encodeURIComponent(entry.name);
        const absolute = resolve(credentials, entry.name).replaceAll('\\', '/');
        for (const path of ['apikey/' + name, '@fs/' + encodeURI(absolute)]) {
            const response = await fetch(new URL(path, origin), { method: 'HEAD', redirect: 'error' });
            assert.equal(response.status, 403, 'Development server must deny credential URLs before testing');
        }
    }
    console.log('Credential URL checks passed (403).');
    browser = await chromium.launch({ channel: 'msedge' });
    for (const provider of providers.filter(p => !parallel || p.effort !== 'on')) {
        const page = await browser.newPage();
        try {
            await page.goto(new URL('#/lobby?panel=ai', origin).href);
            await page.getByRole('button',{name:'新增 AI'}).click();
            await page.getByLabel('AI 昵称').fill(provider.id);
            await page.getByLabel('模型厂商').selectOption(provider.id);
            assert.equal(await page.getByLabel('模型名称').inputValue(), provider.model, 'Unexpected default model');
            const effort = page.locator('input[type="radio"][value="'+provider.effort+'"]');
            if (provider.effort === 'on') await effort.check();
            else assert.ok(await effort.isChecked(), 'Unexpected default thinking setting');
            await page.getByLabel('保存位置').selectOption({label:'仅当前页面'});
            const matches = files.filter(entry => provider.keyFile
                ? entry.name === provider.keyFile : entry.name.toLowerCase().includes(provider.id));
            assert.equal(matches.length, 1, 'Expected one credential file for this provider');
            const key = (await readFile(join(credentials, matches[0].name), 'utf8')).trim();
            // A bearer token can include punctuation such as periods.
            assert.ok(/^[A-Za-z0-9._~+/-]+=*$/.test(key), 'Expected a plain API key on one line');
            // Supply the secret as a browser protocol argument. Keep it out of command lines, URLs and logs.
            if (!parallel) {
                await page.getByLabel('模型 API Key').fill(key);
                await page.getByRole('button',{name:'保存配置'}).click();
                await page.getByText('已添加到本页',{exact:true}).waitFor();
                await page.getByRole('button',{name:'查看 '+provider.id,exact:true}).click();
                await page.getByRole('region',{name:'配置详情'}).getByText(provider.endpoint,{exact:true}).waitFor();
                await page.getByRole('button',{name:'测试联通'}).click();
                const result = page.getByRole('tabpanel').getByRole('status');
                const detail = await result.innerText({timeout:75_000});
                const passed = await result.getAttribute('data-probe-passed') === 'true';
                console.log(JSON.stringify({ origin, browser: 'Edge ' + browser.version(), ...provider, passed, detail }));
                failed ||= !passed;
                if (!passed) continue;
            }
            {
                const decision = await page.evaluate(async ({config,parallel}) => {
                    const worker = new Worker('/src/ai/probe.worker.ts', { type: 'module' });
                    try {
                        return await new Promise((resolve, reject) => {
                            const timer = setTimeout(() => reject(new Error('Decision timeout')), 65_000);
                            worker.onerror = () => { clearTimeout(timer); reject(new Error('Worker failed')); };
                            worker.onmessage = event => { clearTimeout(timer); resolve(event.data); };
                            worker.postMessage({ ...config, kind: 'decision', timeoutMs: 60_000,
                                observation: parallel ? JSON.stringify({task:'本轮你决定公开说“我说完了。”并立即交棒。请在同一回复中同时调用 speak 和 end_speak，各一次。',notes:[],
                                    options:[{action:'game_chat',channel:'game',task:'发送刚刚决定的公开发言。'},{action:'end_speech',task:'发言后交棒。'}]})
                                    : JSON.stringify({notes:[],options:[{action:'vote',task:'投票给 2 号',candidates:[2]}]}) });
                        });
                    } finally { worker.terminate(); }
                }, {parallel,config:{provider:provider.id, model:provider.model, apiKey:key, reasoningEffort:provider.effort}});
                const names = decision.ok ? decision.calls.map(call => call.tool) : [];
                const valid = decision.ok && decision.calls.every(call => !call.invalid) && (parallel
                    ? names.length === 2 && names.includes('speak') && names.includes('end_speak')
                    : names.length === 1 && names[0] === 'vote' && decision.calls[0].args.target === 2);
                failed ||= !valid;
                console.log(JSON.stringify({ provider: provider.id, model: provider.model, effort: provider.effort, decision: Boolean(valid), requests:1, tools:names,
                    detail: decision.ok ? '决策参数核对' : decision.detail, status: decision.status }));
            }
        } catch (error) {
            // Browser automation errors can include the arguments of failed input operations.
            const detail = error instanceof assert.AssertionError && !error.generatedMessage ? error.message : 'Browser test did not finish';
            console.error(provider.id + ' (' + provider.effort + '): ' + detail);
            failed = true;
        } finally {
            await page.close();
        }
    }
} finally {
    await browser?.close();
    await server.close();
}
if (failed) process.exitCode = 1;

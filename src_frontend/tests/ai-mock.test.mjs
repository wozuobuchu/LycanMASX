import assert from 'node:assert/strict';
import test from 'node:test';
import { openReleaseBrowser } from './release-browser.mjs';

test('provider tools use synthetic credentials and intercepted API responses in Edge', async t => {
    const { origin, context } = await openReleaseBrowser(t);
    const page = await context.newPage();
    const rail = page.getByRole('navigation', { name: '侧栏工具' });
    const tool = name => rail.getByRole('link', { name, exact: true });
    const mainNav = page.getByRole('navigation', { name: '主导航' });
    const calls = [];
    let scenario = 'valid';
    await context.route(/^https:\/\/api\.(deepseek|openai|anthropic)\.com\//, async route => {
        const request = route.request();
        const url = new URL(request.url());
        const body = request.postDataJSON();
        const headers = await request.allHeaders();
        calls.push({ url: url.href, model: body.model, key: headers.authorization ?? headers['x-api-key'] });
        if (scenario === 'pending') return;
        if (scenario === 'network') { await route.abort('failed'); return; }
        if (scenario === 'auth') { await route.fulfill({ status: 401, json: { error: { message: 'denied' } } }); return; }
        const value = scenario === 'wrong input' ? 'wrong' : 'lycan-ready';
        const args = JSON.stringify({ value });
        if (url.hostname === 'api.deepseek.com') {
            const message = scenario === 'text' ? { role: 'assistant', content: 'Hello' }
                : { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'echo', arguments: args } }] };
            await route.fulfill({ json: { id: 'mock', created: 1, model: body.model, choices: [{ index: 0, finish_reason: scenario === 'text' ? 'stop' : 'tool_calls', message }] } });
        } else if (url.hostname === 'api.openai.com') {
            await route.fulfill({ json: { id: 'resp_1', object: 'response', status: 'completed', created_at: 1, model: body.model,
                output: [{ type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'echo', arguments: args }],
                usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } } });
        } else {
            await route.fulfill({ json: { type: 'message', id: 'msg_1', role: 'assistant', model: body.model,
                content: [{ type: 'tool_use', id: 'toolu_1', name: 'echo', input: { value } }], stop_reason: 'tool_use', usage: { input_tokens: 5, output_tokens: 5 } } });
        }
    });
    await page.goto(origin + '/#/lobby?panel=ai');
    const keyInput = page.getByLabel('临时 API Key');
    await keyInput.fill('mock-unsent');
    await mainNav.getByRole('link', { name: '复盘' }).click();
    await page.getByRole('heading', { name: '对局复盘' }).waitFor();
    assert.equal(await keyInput.inputValue(), 'mock-unsent');
    await tool('图鉴').click();
    await tool('AI 管理').click();
    assert.equal(await keyInput.inputValue(), '');
    for (const [id, model, endpoint, mode, expected] of [
        ['deepseek', 'deepseek-flash', 'api.deepseek.com/chat/completions', 'valid', '验证通过'],
        ['openai', 'gpt-6-luna', 'api.openai.com/v1/responses', 'valid', '验证通过'],
        ['anthropic', 'mock-anthropic', 'api.anthropic.com/v1/messages', 'valid', '验证通过'],
        ['deepseek', 'deepseek-flash', 'api.deepseek.com/chat/completions', 'wrong input', '参数不符'],
        ['deepseek', 'deepseek-flash', 'api.deepseek.com/chat/completions', 'text', '未返回工具调用'],
        ['openai', 'gpt-6-luna', 'api.openai.com/v1/responses', 'auth', 'HTTP 401'],
        ['openai', 'gpt-6-luna', 'api.openai.com/v1/responses', 'network', '网络或跨域失败'],
    ]) {
        scenario = mode;
        await page.getByLabel('厂商', { exact: true }).selectOption(id);
        await page.getByLabel('模型 ID').fill(model);
        await page.getByLabel('临时 API Key').fill('mock-' + id);
        const count = calls.length;
        await page.getByRole('button', { name: '测试直连' }).click();
        const status = page.locator('.probe-result:is([data-state="passed"], [data-state="failed"])');
        await status.waitFor();
        assert.match(await status.innerText(), new RegExp(expected), id + ': ' + mode);
        assert.deepEqual(calls.slice(count), [{ url: 'https://' + endpoint, model, key: (id === 'anthropic' ? '' : 'Bearer ') + 'mock-' + id }]);
        assert.equal(await page.getByLabel('临时 API Key').inputValue(), '');
    }
    for (const action of ['close', 'switch']) {
        scenario = 'pending';
        const endpoint = await page.locator('.destination code').innerText();
        const reachedProvider = context.waitForEvent('request', {
            predicate: request => request.url() === endpoint, timeout: 10000,
        });
        await keyInput.fill('mock-pending');
        const started = page.waitForEvent('worker');
        await page.getByRole('button', { name: '测试直连' }).click();
        const stopped = (await started).waitForEvent('close', { timeout: 10000 });
        await reachedProvider;
        if (action === 'close') await page.getByRole('button', { name: '关闭侧栏' }).click();
        else await tool('帮助').click();
        await stopped;
        await tool('AI 管理').click();
        assert.equal(await keyInput.inputValue(), '');
        assert.equal(await page.locator('.probe-result').getAttribute('data-state'), 'idle');
    }
});

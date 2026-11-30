import assert from 'node:assert/strict';
import test from 'node:test';
import { openReleaseBrowser } from './release-browser.mjs';
import { decide } from '../src/ai/model.ts';

test('local profiles replace the encrypted store and reuse the saved provider key across reloads', async t => {
    const {origin,context} = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.goto(origin);
    await page.evaluate(()=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('lycan-ai-profiles',1);
        open.onupgradeneeded=()=>{
            const store=open.result.createObjectStore('profiles',{keyPath:'id'});
            store.put({id:'old',nickname:'旧席位',model:'deepseek-flash',provider:'deepseek',revision:'v1',
                salt:new Uint8Array(16),iv:new Uint8Array(12),encrypted:new ArrayBuffer(24)});
        };
        open.onsuccess=()=>{open.result.close();resolve();};
        open.onerror=()=>reject(open.error);
    }));
    await page.goto(origin+'/#/lobby?panel=ai');
    const button = name=>page.getByRole('button',{name,exact:true});
    const configTab = page.getByRole('tab',{name:'AI 配置'});
    const testTab = page.getByRole('tab',{name:'连接测试'});
    const credentials=[];
    await context.route(/^https:\/\/api\.(deepseek|openai)\.com\//,async route=>{
        credentials.push([new URL(route.request().url()).hostname,await route.request().headerValue('authorization')]);
        await route.fulfill({status:401,json:{error:{message:'offline test'}}});
    });
    await button('新增 AI').click();
    assert.ok(await page.getByLabel('保存到本机').isChecked());
    assert.equal(await page.getByLabel(/口令/).count(),0);
    await page.getByLabel('AI 昵称').fill('月下狼');
    await page.getByLabel('模型 API Key').fill('mock-profile-secret');
    await button('保存配置').click();
    await page.getByText('已保存到本机',{exact:true}).waitFor();
    const saved=await page.evaluate(()=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('lycan-ai-profiles');
        open.onsuccess=()=>{
            const db=open.result, rows=db.transaction('profiles').objectStore('profiles').getAll();
            rows.onsuccess=()=>{resolve({version:db.version,rows:rows.result});db.close();};
            rows.onerror=()=>reject(rows.error);
        };
        open.onerror=()=>reject(open.error);
    }));
    assert.equal(saved.version,2);assert.equal(saved.rows.length,1);
    assert.equal(saved.rows[0].nickname,'月下狼');assert.equal(saved.rows[0].apiKey,'mock-profile-secret');
    await page.reload();
    await testTab.click();
    await button('测试联通').click();
    await page.getByText('认证失败或权限不足 HTTP 401',{exact:true}).waitFor();
    await configTab.click();
    await button('复制').click();
    await page.getByLabel('模型厂商').selectOption('openai');
    await button('保存配置').click();
    await page.getByText('请填写 1–16 字节昵称、模型和对应厂商的 Key').waitFor();
    await button('取消').click();
    await button('编辑').click();
    await page.getByLabel('模型厂商').selectOption('openai');
    await page.getByLabel('模型 API Key').fill('mock-edited-openai');
    await button('保存配置').click();
    await page.getByText('已保存到本机',{exact:true}).waitFor();
    await button('复制').click();
    await page.getByLabel('AI 昵称').fill('临时席');
    await page.getByLabel('保存到本机').uncheck();
    await button('保存配置').click();
    await page.getByText('已添加到本页',{exact:true}).waitFor();
    await page.reload();
    await testTab.click();
    await button('测试联通').click();
    assert.deepEqual(await page.getByLabel('选择 AI').locator('option').allTextContents(),['月下狼 gpt-6-luna']);
    await page.getByText('认证失败或权限不足 HTTP 401',{exact:true}).waitFor();
    assert.deepEqual(credentials,[['api.deepseek.com','Bearer mock-profile-secret'],['api.openai.com','Bearer mock-edited-openai']]);
});

test('seat decisions use one provider-bound call and return only a validated move or a sanitized failure', async t => {
    const move = { option: 1, targets: [0], helpers: [], choice: '', text: '' };
    let scenario = 'valid';
    const calls = [];
    t.mock.method(globalThis, 'fetch', async (url, init) => {
        const body = JSON.parse(init.body);
        calls.push({ url: String(url), init, body });
        if (scenario === 'timeout') return new Promise((_, reject) => {
            const guard = setTimeout(() => reject(new Error('Missing request abort')), 1000);
            const abort = () => { clearTimeout(guard); reject(init.signal.reason); };
            if (init.signal.aborted) abort();
            else init.signal.addEventListener('abort', abort, { once: true });
        });
        if (scenario === 'limited') return Response.json({ error: { message: 'secret-from-response' } },
            { status: 429, headers: { 'Retry-After': '3' } });
        const args = scenario === 'malformed' ? '{?' : JSON.stringify(scenario === 'invalid' ? { ...move, option: 99 }
            : scenario === 'extra' ? { ...move, private_data: 'secret-from-response' } : move);
        const name = scenario === 'wrong tool' ? 'different_tool' : 'choose_move';
        const ids = scenario === 'multiple' ? ['one', 'two'] : ['one'];
        if (String(url).includes('deepseek.com')) return Response.json({
            id: 'test', model: body.model, created: 1, choices: [{ index: 0, finish_reason: 'tool_calls',
                message: { role: 'assistant', content: null, tool_calls: ids.map(id => ({ id, type: 'function',
                    function: { name, arguments: args } })) } }],
        });
        if (String(url).includes('anthropic.com')) return Response.json({
            type:'message', id:'msg_1', role:'assistant', model:body.model,
            content:ids.map(id=>({type:'tool_use',id,name,input:scenario==='malformed' ? {} : JSON.parse(args)})),
            stop_reason:'tool_use', usage:{input_tokens:8,output_tokens:6}
        });
        return Response.json({ id: 'resp_1', object: 'response', status: 'completed', created_at: 1, model: body.model,
            output: ids.map(id => ({ id: 'fc_' + id, call_id: id, type: 'function_call', name, arguments: args })),
            usage: { input_tokens: 8, output_tokens: 6, total_tokens: 14 } });
    });
    for (const [provider, model, endpoint] of [
        ['deepseek', 'deepseek-flash', 'https://api.deepseek.com/chat/completions'],
        ['openai', 'gpt-6-luna', 'https://api.openai.com/v1/responses'],
        ['anthropic', 'mock-anthropic', 'https://api.anthropic.com/v1/messages'],
    ]) {
        const request = { provider, model, apiKey: 'fake-' + provider, kind: 'decision',
            observation: '只提供我的可见记录', optionCount: 2, timeoutMs: 5000 };
        for (scenario of ['valid', 'invalid', 'limited', 'malformed', 'wrong tool', 'multiple', 'extra', 'timeout']) {
            const previous = calls.length;
            const result = await decide({ ...request, timeoutMs: scenario === 'timeout' ? 75 : request.timeoutMs });
            assert.equal(calls.length, previous + 1);
            const { url, init, body } = calls.at(-1);
            assert.equal(url, endpoint);
            assert.equal(init.redirect, 'error');
            assert.equal(init.credentials, 'omit');
            const headers = new Headers(init.headers);
            if (provider === 'anthropic') assert.equal(headers.get('x-api-key'),'fake-anthropic');
            else assert.equal(headers.get('authorization'), 'Bearer fake-' + provider);
            assert.equal(body.model, model);
            const prompt = JSON.stringify(body);
            assert.match(prompt,/该频道玩家说的中文原话/);
            assert.match(prompt,/不要向玩家报编号或在发言末尾附上括号私记/);
            if(provider !== 'anthropic')assert.equal(provider === 'openai' ? body.reasoning.effort : body.reasoning_effort, 'low');
            if (provider === 'openai') assert.equal(body.store, false);
            if (provider === 'deepseek') assert.equal(body.thinking.type, 'enabled');
            if (scenario === 'valid') assert.deepEqual(result.move, move);
            else {
                assert.equal(result.ok, false);
                assert.doesNotMatch(JSON.stringify(result), /fake-|secret-from-response|只提供/);
                if (scenario === 'limited') assert.equal(result.retryAfterMs, 3000);
                assert.equal(result.reason, scenario === 'limited' ? undefined : scenario === 'timeout' ? 'timeout' : 'invalid_output');
                const expected = scenario === 'limited' ? '限流或额度不足' : scenario === 'timeout' ? '请求超时' : '工具或参数不符';
                assert.equal(result.detail, expected, provider + ' ' + scenario);
            }
        }
    }
});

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
    const connectionTab = page.getByRole('tab',{name:'连接测试'});
    await connectionTab.click();
    const keyInput = page.getByLabel('临时 API Key');
    await keyInput.fill('mock-unsent');
    await mainNav.getByRole('link', { name: '复盘' }).click();
    await page.getByRole('heading', { name: '对局复盘' }).waitFor();
    assert.equal(await keyInput.inputValue(), 'mock-unsent');
    await tool('图鉴').click();
    await tool('AI 管理').click();
    await connectionTab.click();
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
        await connectionTab.click();
        assert.equal(await keyInput.inputValue(), '');
        assert.equal(await page.locator('.probe-result').getAttribute('data-state'), 'idle');
    }
});

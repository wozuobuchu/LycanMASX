import assert from 'node:assert/strict';
import test from 'node:test';
import { openReleaseBrowser } from './release-browser.mjs';
import { addProfile } from './hosted-room.mjs';
import { button } from './room-browser.mjs';
import { decide } from '../src/ai/model.ts';

for (const version of [1, 2]) test('profile upgrade clears version '+version+' and preserves recordings', async t => {
    const {origin,context} = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.goto(origin);
    await page.evaluate(async version => {
        function seed(name, version, setup) {
            return new Promise((resolve,reject) => {
                const open = indexedDB.open(name, version);
                open.onupgradeneeded = () => setup(open.result,open.transaction);
                open.onsuccess = () => { open.result.close(); resolve(); };
                open.onerror = () => reject(open.error);
            });
        }
        await seed('lycan-ai-profiles',version,db => {
            const store = db.createObjectStore('profiles',{keyPath:'id'});
            for (const provider of ['deepseek','openai']) store.add({id:provider,provider,model:'old',nickname:'旧席位',
                ...(version === 1 ? {encrypted:new Uint8Array([1,2])} : {apiKey:'mock-old'})});
        });
        await seed('lycan-game-recordings',2,(db,tx) => {
            for (const name of ['recordings','events','water','snapshots','decisions']) db.createObjectStore(name);
            tx.objectStore('recordings').put({id:'kept'},['fixture','seat','game']);
        });
    },version);
    await page.goto(origin+'/#/lobby?panel=ai');
    // Saving through the UI waits for the upgrade transaction to commit.
    await page.getByRole('button',{name:'新增 AI'}).click();
    await page.getByLabel('AI 昵称').fill('新版');
    await page.getByLabel('模型 API Key').fill('mock-new');
    await page.getByRole('button',{name:'保存配置'}).click();
    await page.getByText('已保存到本机',{exact:true}).waitFor();
    const snapshot = await page.evaluate(async () => {
        function rows(name, store) {
            return new Promise((resolve,reject) => {
                const open = indexedDB.open(name);
                open.onerror = () => reject(open.error);
                open.onsuccess = () => {
                    const db = open.result, get = db.transaction(store).objectStore(store).getAll();
                    get.onsuccess = () => {resolve([db.version,get.result]);db.close();};
                    get.onerror = () => reject(get.error);
                };
            });
        }
        return Promise.all([rows('lycan-ai-profiles','profiles'), rows('lycan-game-recordings','recordings')]);
    });
    const [[profileVersion,profiles], recordings] = snapshot;
    assert.equal(profileVersion,3);
    assert.deepEqual(profiles.map(p=>[p.nickname,p.apiKey,p.reasoningEffort]),[['新版','mock-new','off']]);
    assert.deepEqual(recordings,[2,[{id:'kept'}]]);
    await page.reload();
    await page.getByRole('button',{name:'查看 新版'}).waitFor();
});

test('local profiles save, copy and test their selected effort and provider key', async t => {
    const {origin,context} = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.goto(origin+'/#/lobby?panel=ai');
    const button = name=>page.getByRole('button',{name,exact:true});
    const credentials=[];
    await context.route(/^https:\/\/api\.(deepseek|openai)\.com\//,async route=>{
        const body = route.request().postDataJSON();
        credentials.push([new URL(route.request().url()).hostname,await route.request().headerValue('authorization'),
            body.thinking?.type ?? body.reasoning?.effort]);
        await route.fulfill({status:401,json:{error:{message:'offline test'}}});
    });
    await button('新增 AI').click();
    assert.deepEqual(await page.getByLabel('模型厂商').locator('option').allTextContents(), ['DeepSeek', 'OpenAI']);
    assert.ok(await page.getByRole('radio',{name:'关'}).isChecked());
    assert.equal(await page.getByLabel(/口令/).count(),0);
    await page.getByLabel('AI 昵称').fill('月下狼');
    await page.getByLabel('模型 API Key').fill('mock-profile-secret');
    await button('保存配置').click();
    await page.getByText('已保存到本机',{exact:true}).waitFor();
    await page.reload();
    await button('查看 月下狼').click();
    await button('测试联通').click();
    await page.getByText('认证失败或权限不足 HTTP 401',{exact:true}).waitFor();
    await button('复制').click();
    await page.getByLabel('模型厂商').selectOption('openai');
    await button('保存配置').click();
    await page.getByText('请填写 1–16 字节昵称、模型和对应厂商的 Key').waitFor();
    await button('取消').click();
    await button('编辑').click();
    await page.getByLabel('模型厂商').selectOption('openai');
    assert.ok(await page.getByRole('radio',{name:'low'}).isChecked());
    await page.getByRole('radio',{name:'medium'}).check();
    await page.getByLabel('模型 API Key').fill('mock-edited-openai');
    await button('保存配置').click();
    await page.getByText('已保存到本机',{exact:true}).waitFor();
    await button('复制').click();
    await page.getByLabel('AI 昵称').fill('临时席');
    assert.ok(await page.getByRole('radio',{name:'medium'}).isChecked());
    await page.getByLabel('保存位置').selectOption({label:'仅当前页面'});
    await button('保存配置').click();
    await page.getByText('已添加到本页',{exact:true}).waitFor();
    await page.reload();
    await button('查看 月下狼').click();
    await button('测试联通').click();
    assert.equal(await button('查看 临时席').count(),0);
    await page.getByText('认证失败或权限不足 HTTP 401',{exact:true}).waitFor();
    assert.deepEqual(credentials,[['api.deepseek.com','Bearer mock-profile-secret','disabled'],['api.openai.com','Bearer mock-edited-openai','medium']]);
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
        return Response.json({ id: 'resp_1', object: 'response', status: 'completed', created_at: 1, model: body.model,
            output: ids.map(id => ({ id: 'fc_' + id, call_id: id, type: 'function_call', name, arguments: args })),
            usage: { input_tokens: 8, output_tokens: 6, total_tokens: 14 } });
    });
    for (const [provider, model, endpoint, reasoningEffort] of [
        ['deepseek', 'deepseek-flash', 'https://api.deepseek.com/chat/completions','off'],
        ['deepseek', 'deepseek-flash', 'https://api.deepseek.com/chat/completions','low'],
        ['openai', 'gpt-6-luna', 'https://api.openai.com/v1/responses','low'],
        ['openai', 'gpt-6-luna', 'https://api.openai.com/v1/responses','medium'],
    ]) {
        const request = { provider, model, reasoningEffort, apiKey: 'fake-' + provider, kind: 'decision',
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
            assert.equal(headers.get('authorization'), 'Bearer fake-' + provider);
            assert.equal(body.model, model);
            const prompt = JSON.stringify(body);
            assert.match(prompt,/该频道玩家说的中文原话/);
            assert.match(prompt,/每次发言最多五句话/);
            assert.match(prompt,/不要向玩家报编号或在发言末尾附上括号私记/);
            assert.equal(provider === 'openai' ? body.reasoning.effort : body.reasoning_effort,
                reasoningEffort === 'off' ? undefined : reasoningEffort);
            if (provider === 'openai') assert.equal(body.store, false);
            if (provider === 'deepseek') {
                assert.equal(body.thinking.type, reasoningEffort === 'off' ? 'disabled' : 'enabled');
                assert.deepEqual(body.tool_choice, reasoningEffort === 'off' ? {type:'function',function:{name:'choose_move'}} : 'auto');
            }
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
    await context.route(/^https:\/\/api\.(deepseek|openai)\.com\//, async route => {
        const request = route.request();
        const url = new URL(request.url());
        const body = request.postDataJSON();
        const headers = await request.allHeaders();
        const effort = body.thinking?.type === 'disabled' ? 'off' : body.reasoning_effort ?? body.reasoning?.effort;
        calls.push({ url: url.href, model: body.model, key: headers.authorization, effort });
        if (scenario === 'pending') return;
        if (scenario === 'network') { await route.abort('failed'); return; }
        if (scenario === 'auth') { await route.fulfill({ status: 401, json: { error: { message: 'denied' } } }); return; }
        const value = scenario === 'wrong input' ? 'wrong' : 'lycan-ready';
        const args = JSON.stringify({ value });
        if (url.hostname === 'api.deepseek.com') {
            const message = scenario === 'text' ? { role: 'assistant', content: 'Hello' }
                : { role: 'assistant', content: null, tool_calls: [{ id: 'call_1', type: 'function', function: { name: 'echo', arguments: args } }] };
            await route.fulfill({ json: { id: 'mock', created: 1, model: body.model, choices: [{ index: 0, finish_reason: scenario === 'text' ? 'stop' : 'tool_calls', message }] } });
        } else {
            await route.fulfill({ json: { id: 'resp_1', object: 'response', status: 'completed', created_at: 1, model: body.model,
                output: [{ type: 'function_call', id: 'fc_1', call_id: 'call_1', name: 'echo', arguments: args }],
                usage: { input_tokens: 5, output_tokens: 5, total_tokens: 10 } } });
        }
    });
    await page.goto(origin + '/#/lobby?panel=ai');
    await button(page,'新增 AI').click();
    const keyInput = page.getByLabel('模型 API Key');
    await keyInput.fill('mock-unsent');
    await mainNav.getByRole('link', { name: '复盘' }).click();
    await page.getByRole('heading', { name: '对局复盘' }).waitFor();
    assert.equal(await keyInput.inputValue(), 'mock-unsent');
    await tool('图鉴').click();
    await tool('AI 管理').click();
    await button(page,'新增 AI').click();
    assert.equal(await keyInput.inputValue(), '');
    await button(page,'取消').click();
    const testConnection = button(page,'测试联通');
    const status = page.getByRole('tabpanel').getByRole('status');
    const profiles = [
        ['deepseek', 'deepseek-flash', 'https://api.deepseek.com/chat/completions', 'off', [['wrong input','参数不符'],['text','未返回工具调用']]],
        ['deepseek', 'deepseek-flash', 'https://api.deepseek.com/chat/completions', 'low', []],
        ['openai', 'gpt-6-luna', 'https://api.openai.com/v1/responses', 'low', [['auth','HTTP 401'],['network','网络或跨域失败']]],
        ['openai', 'gpt-6-luna', 'https://api.openai.com/v1/responses', 'medium', []],
    ];
    for (const [index, [id,model,url,effort,failures]] of profiles.entries()) {
        await addProfile(page,index+1,id,'mock-'+id,{effort:effort === 'off' ? '关' : effort});
        await button(page,'查看 AI-'+(index+1)).click();
        for (const [mode,expected] of [['valid','验证通过'], ...failures]) {
            scenario = mode;
            const count = calls.length;
            await testConnection.click();
            await status.filter({hasText:expected}).waitFor();
            assert.deepEqual(calls.slice(count), [{ url, model, key:'Bearer mock-'+id, effort }]);
        }
    }
    for (const action of ['close', 'switch']) {
        scenario = 'pending';
        await button(page,'查看 AI-1').click();
        const reachedProvider = context.waitForEvent('request', {
            predicate: request => request.url() === 'https://api.deepseek.com/chat/completions', timeout: 10000,
        });
        const started = page.waitForEvent('worker');
        await testConnection.click();
        const stopped = (await started).waitForEvent('close', { timeout: 10000 });
        await reachedProvider;
        if (action === 'close') await page.getByRole('button', { name: '关闭侧栏' }).click();
        else await tool('帮助').click();
        await stopped;
        await tool('AI 管理').click();
        await button(page,'查看 AI-1').waitFor();
        assert.equal(await status.count(),0);
    }
});

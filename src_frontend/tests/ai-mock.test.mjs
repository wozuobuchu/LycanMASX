import assert from 'node:assert/strict';
import test from 'node:test';
import './ai-profiles-v43.test.mjs';
import { openReleaseBrowser, shareReleaseBrowser } from './release-browser.mjs';
import { addProfile } from './hosted-room.mjs';
import { button } from './room-browser.mjs';
import { decide, probe } from '../src/ai/model.ts';
import { skills } from '../src/data/catalog.ts';

// Keep global fetch mocks serial while reusing the browser for the profile tests.
shareReleaseBrowser();

test('the provider receives the full inference budget while a profile probe keeps its own timeout',async t=>{
    const budgets=[];
    const config={language:'zh-Hans',provider:'deepseek',model:'mock',reasoningEffort:'low',apiKey:'offline'};
    t.mock.method(AbortSignal,'timeout',ms=>{budgets.push(ms);return new AbortController().signal;});
    t.mock.method(globalThis,'fetch',async()=>new Response(null,{status:503}));
    const request=await decide({...config,kind:'decision',timeoutMs:133000,
        observation:JSON.stringify({notes:[],options:[{action:'vote',task:'投票',candidates:[0,null]}]})});
    assert.equal(request.status,503);
    assert.equal((await probe(config)).passed,false);
    assert.deepEqual(budgets,[133000,60000]);
});
const qwenEndpoint = 'https://maas.qianwenaiapi.com/compatible-mode/v1/chat/completions';
const xiaomiEndpoint = 'https://api.xiaomimimo.com/v1/chat/completions';
const providerRoutes = /^https:\/\/(?:api\.(?:deepseek|openai|xiaomimimo)\.com|maas\.qianwenaiapi\.com)\//;

for (const version of [1, 2, 3]) test('profile upgrade clears legacy keys from version '+version+' and preserves recordings', async t => {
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
                reasoningEffort:provider==='deepseek' ? 'off' : 'low',revision:'old',
                ...(version === 1 ? {encrypted:new Uint8Array([1,2])} : {apiKey:'mock-old'})});
            if (version === 3) store.add({id:'current',provider:'deepseek',model:'mock',nickname:'保留',
                apiKey:'mock-current',language:'ja',reasoningEffort:'off',revision:'current'});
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
    assert.equal(profileVersion,4);
    assert.deepEqual(profiles.map(p=>[p.nickname,p.apiKey,p.reasoningEffort]),[['新版','mock-new','off']]);
    assert.deepEqual(recordings,[2,[{id:'kept'}]]);
    await page.reload();
    await page.getByRole('button',{name:'查看 新版'}).waitFor();
});

test('AI editor keeps validation, focus and effort selection visible on short screens', async t => {
    const {origin,context} = await openReleaseBrowser(t,{reducedMotion:'reduce',forcedColors:'active'});
    const page = await context.newPage();
    await page.goto(origin+'/#/lobby?panel=ai');
    const panel = page.getByRole('dialog',{name:'AI 管理'});
    await button(page,'新增 AI').click();
    assert.notEqual(await panel.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
    await page.getByLabel('模型厂商').selectOption('openai');
    const efforts = page.getByRole('group',{name:'思考强度'});
    const backgrounds = await efforts.locator('label span').evaluateAll(nodes=>nodes.map(el=>getComputedStyle(el).backgroundColor));
    assert.notEqual(backgrounds[0],backgrounds[1]);
    await page.getByLabel('AI 昵称').fill('本机测试');
    const save = button(page,'保存配置');
    const error = panel.getByRole('status').filter({hasText:'请填写'});
    for (const viewport of [{width:320,height:400},{width:900,height:360}]) {
        await page.setViewportSize(viewport);
        await save.focus();
        await page.keyboard.press('Enter');
        await error.waitFor();
        assert.ok(await save.evaluate(el=>el === document.activeElement));
        for (const item of [error,save]) assert.ok(await item.evaluate(el=>{
            const rect = el.getBoundingClientRect();
            return [rect.top+1,rect.bottom-1].every(y=>el.contains(document.elementFromPoint(rect.x+rect.width/2,y)));
        }), 'AI save and error must both be visible');
        await page.emulateMedia({forcedColors:'none'});
    }
});

test('AI profile preview shows the saved language as text until Edit is clicked',async t=>{
    const {origin,context}=await openReleaseBrowser(t);
    const page=await context.newPage();
    await page.goto(origin+'/#/lobby?panel=ai');
    await addProfile(page,1,'deepseek','mock-key',{remember:true});
    const preview=page.locator('.profile-detail dl');
    const picker=page.locator('[data-language=ai]');
    await preview.waitFor();
    assert.equal(await picker.count(),0);
    assert.equal(await preview.getByText('CHS',{exact:true}).getAttribute('title'),'简体中文');
    await button(page,'编辑').click();
    await picker.click();
    await page.getByRole('menuitemradio',{name:'JA'}).click();
    await button(page,'保存配置').click();
    await preview.waitFor();
    assert.equal(await picker.count(),0);
    assert.equal(await preview.getByText('JA',{exact:true}).getAttribute('title'),'日本語');
    await page.reload();
    await button(page,'查看 AI-1').click();
    assert.equal(await preview.getByText('JA',{exact:true}).innerText(),'JA');
    assert.equal(await preview.getByRole('button').count(),0);
});

test('local profiles save, copy and test their selected effort and provider key', async t => {
    const {origin,context} = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.goto(origin+'/#/lobby?panel=ai');
    const button = name=>page.getByRole('button',{name,exact:true});
    const credentials=[];
    await context.route(providerRoutes,async route=>{
        const body = route.request().postDataJSON();
        credentials.push([new URL(route.request().url()).hostname,await route.request().headerValue('authorization'),
            body.enable_thinking ?? body.thinking?.type ?? body.reasoning?.effort]);
        await route.fulfill({status:401,json:{error:{message:'offline test'}}});
    });
    await button('新增 AI').click();
    assert.deepEqual(await page.getByLabel('模型厂商').locator('option').allTextContents(), ['DeepSeek', 'OpenAI', 'Qwen', '小米 MiMo']);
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
    for (const [provider, model, nickname] of [
        ['qwen', 'qwen3.8-flash', '千问席'], ['xiaomi', 'mimo-v2.6-flash', '小米席'],
    ]) {
        await page.getByRole('tab',{name:'AI 配置'}).click();
        await button('查看 月下狼').click();
        await button('复制').click();
        await page.getByLabel('模型 API Key').fill('mock-unsaved-openai');
        await page.getByLabel('模型厂商').selectOption(provider);
        assert.equal(await page.getByLabel('模型 API Key').inputValue(),'');
        assert.equal(await page.getByLabel('模型名称').inputValue(),model);
        assert.deepEqual(await page.getByRole('group',{name:'思考强度'}).locator('label span').allTextContents(),['关','开']);
        assert.ok(await page.getByRole('radio',{name:'关',exact:true}).isChecked());
        await page.getByRole('radio',{name:'开',exact:true}).check();
        await page.getByLabel('AI 昵称').fill(nickname);
        await page.getByLabel('模型名称').fill(provider+'-custom');
        await page.getByLabel('模型 API Key').fill('mock-'+provider);
        await button('保存配置').click();
        await page.getByText('已保存到本机',{exact:true}).waitFor();
        await page.reload();
        const profile = button('查看 '+nickname);
        assert.ok((await profile.locator('svg use').getAttribute('href')).endsWith('#'+provider));
        await profile.click();
        await button('测试联通').click();
        await page.getByText('认证失败或权限不足 HTTP 401',{exact:true}).waitFor();
        await button('复制').click();
        assert.equal(await page.getByLabel('模型名称').inputValue(),provider+'-custom');
        assert.ok(await page.getByRole('radio',{name:'开',exact:true}).isChecked());
        await page.getByRole('tab',{name:'房间调度'}).click();
        const row = page.getByRole('listitem').filter({hasText:nickname});
        assert.ok((await row.locator('svg.portrait use').getAttribute('href')).endsWith('#'+provider));
        await row.getByText('思考 开',{exact:true}).waitFor();
    }
    assert.deepEqual(credentials,[['api.deepseek.com','Bearer mock-profile-secret','disabled'],
        ['api.openai.com','Bearer mock-edited-openai','medium'],['maas.qianwenaiapi.com','Bearer mock-qwen',true],
        ['api.xiaomimimo.com','Bearer mock-xiaomi','enabled']]);
});

test('seat decisions use one provider-bound call and preserve ordered tool calls and sanitized step errors', async t => {
    const move = {target:0};
    const skillOffers = [
        {action:'use_skill',skill:'inspect_alignment',skill_instance_id:'16',task:'从本轮候选中查验一人',min_targets:1,max_targets:1,candidates:[0,3]},
        {action:'use_skill',skill:'protect',skill_instance_id:'34',task:'按本轮候选选择守护目标',min_targets:0,max_targets:1,candidates:[0,1]},
        {action:'decision',skill:'shoot',decision_id:'7',task:'答复死亡技能',choices:['reject','accept'],min_targets:1,max_targets:1,candidates:[0,3]},
        {action:'decision',skill:'patrol',decision_id:'8',task:'选择巡猎方向',choices:['clockwise','counterclockwise','reject'],max_targets:0},
    ];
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
        const args = scenario === 'malformed' ? '{?' : JSON.stringify(scenario === 'invalid' ? { ...move, target: 99 }
            : scenario === 'missing' ? { ...move, target: undefined }
            : scenario === 'typo' ? {targte:0} : scenario === 'wrong type' ? {target:'0'}
            : scenario === 'extra' ? { ...move, private_data: 'secret-from-response' } : move);
        const name = scenario === 'wrong tool' ? 'different_tool' : 'vote';
        const ids = scenario === 'none' ? [] : ['multiple','mixed'].includes(scenario) ? ['one', 'two'] : ['one'];
        if (String(url).endsWith('/chat/completions')) return Response.json({
            id: 'test', model: body.model, created: 1, choices: [{ index: 0, finish_reason: 'tool_calls',
                message: { role: 'assistant', content: null, tool_calls: ids.map(id => ({ id, type: 'function',
                    function: { name, arguments: scenario === 'mixed' && id === 'two' ? '{}' : args } })) } }],
        });
        return Response.json({ id: 'resp_1', object: 'response', status: 'completed', created_at: 1, model: body.model,
            output: ids.map(id => ({ id: 'fc_' + id, call_id: id, type: 'function_call', name, arguments: scenario === 'mixed' && id === 'two' ? '{}' : args })),
            usage: { input_tokens: 8, output_tokens: 6, total_tokens: 14 } });
    });
    for (const [provider, model, endpoint, reasoningEffort] of [
        ['deepseek', 'deepseek-flash', 'https://api.deepseek.com/chat/completions','off'],
        ['deepseek', 'deepseek-flash', 'https://api.deepseek.com/chat/completions','low'],
        ['openai', 'gpt-6.2-sol', 'https://api.openai.com/v1/responses','low'],
        ['openai', 'gpt-6.2-sol', 'https://api.openai.com/v1/responses','medium'],
        ['qwen', 'qwen3.8-flash', qwenEndpoint, 'off'],
        ['qwen', 'qwen3.8-flash', qwenEndpoint, 'on'],
        ['xiaomi', 'mimo-v2.6-flash', xiaomiEndpoint, 'off'],
        ['xiaomi', 'mimo-v2.6-flash', xiaomiEndpoint, 'on'],
    ]) {
        const request = { provider, model, reasoningEffort, apiKey: 'fake-' + provider, kind: 'decision',
            observation: JSON.stringify({task:'只提供我的可见记录',notes:[],options:[
                {action:'vote',task:'投票',candidates:[0,null]},{action:'pass',task:'放弃'},...skillOffers]}), timeoutMs: 5000 };
        for (scenario of ['valid', 'invalid', 'limited', 'malformed', 'wrong tool', 'multiple', 'mixed', 'none', 'missing', 'typo', 'wrong type', 'extra', 'timeout']) {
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
            assert.match(prompt,/该频道玩家说的简体中文原话/);
            assert.match(prompt,/每次发言最多五句话/);
            assert.match(prompt,/不要向玩家报编号或在发言末尾附上括号私记/);
            if (provider === 'openai') {
                assert.equal(body.reasoning.effort, reasoningEffort);
                assert.equal(body.store, false);
            }
            if (provider === 'deepseek') {
                assert.equal(body.reasoning_effort, reasoningEffort === 'off' ? undefined : reasoningEffort);
                assert.equal(body.thinking.type, reasoningEffort === 'off' ? 'disabled' : 'enabled');
            }
            if (provider === 'qwen') {
                assert.equal(body.enable_thinking, reasoningEffort === 'on');
                assert.equal(body.reasoning_effort, undefined);
            }
            if (provider === 'xiaomi') {
                assert.deepEqual(body.thinking, {type: reasoningEffort === 'on' ? 'enabled' : 'disabled'});
                assert.equal(body.tool_choice, 'auto');
            }
            const tools = body.tools.map(t => t.function ?? t);
            assert.deepEqual(tools.map(t => t.name), ['vote','pass','use_skill_16','use_skill_34','reply_7','reply_8']);
            if (scenario === 'valid') {
                for (const offer of skillOffers) {
                    const name = offer.action === 'decision' ? 'reply_'+offer.decision_id : 'use_skill_'+offer.skill_instance_id;
                    const {description} = tools.find(t => t.name === name);
                    assert.ok(description.includes(skills[offer.skill].name));
                    assert.ok(description.includes(skills[offer.skill].effect));
                    assert.ok(description.includes(offer.task));
                }
                assert.match(tools.find(t=>t.name==='reply_7').description,/accept.*1 个不同座号.*reject.*\[\]/);
                assert.match(tools.find(t=>t.name==='reply_8').description,/clockwise.*counterclockwise.*reject.*省略 targets/);
            }
            assert.equal(body.tool_choice,provider === 'openai' ? 'required' : 'auto');
            if (['qwen','openai'].includes(provider)) assert.equal(body.parallel_tool_calls,true);
            if (['valid','extra','multiple','mixed'].includes(scenario)) {
                assert.equal(result.ok,true);
                assert.deepEqual(result.calls[0],{id:'one',index:0,tool:'vote',args:move});
                assert.equal(result.calls.length,['multiple','mixed'].includes(scenario) ? 2 : 1);
                if (scenario === 'mixed') assert.match(result.calls[1].error,/target 未提供.*\[0,null\]/);
                if (scenario === 'multiple') assert.deepEqual(result.calls[1],{id:'two',index:1,tool:'vote',args:move});
            } else if (!['limited','none','timeout'].includes(scenario)) {
                assert.equal(result.ok,true,scenario);
                const {error} = result.calls[0];
                assert.ok(error);
                if (scenario === 'invalid') assert.match(error,/target 收到 99.*\[0,null\]/);
                if (scenario === 'wrong type') assert.match(error,/target 收到 "0".*\[0,null\].*直接写 0（不用引号）/);
                if (scenario === 'missing' || scenario === 'typo') assert.match(error,/target 未提供.*\[0,null\]/);
                if (scenario === 'typo') assert.doesNotMatch(JSON.stringify(result),/targte/);
                if (scenario === 'malformed') assert.match(error,/应提交 JSON 对象.*target/);
                assert.doesNotMatch(JSON.stringify(result),/secret-from-response/);
            } else {
                assert.equal(result.ok, false);
                assert.doesNotMatch(JSON.stringify(result), /fake-|secret-from-response|只提供/);
                if (scenario === 'limited') assert.equal(result.retryAfterMs, 3000);
                assert.equal(result.reason, scenario === 'limited' ? undefined : scenario === 'timeout' ? 'timeout' : 'invalid_output');
                const expected = scenario === 'limited' ? '限流或额度不足' : scenario === 'timeout' ? '请求超时' : '工具或参数不符';
                if (scenario === 'none') assert.match(result.detail,/未返回工具调用|工具或参数不符/);
                else assert.equal(result.detail, expected, provider + ' ' + scenario);
            }
        }
    }
});

test('decision errors identify array entries, dependent target counts and note fields from the actual offer',async t=>{
    const options=[
        {action:'use_skill',skill_instance_id:'4',candidates:[0,3],min_targets:1,max_targets:2,helpers:[1,2],helper_count:1},
        {action:'decision',decision_id:'7',choices:['accept','reject'],candidates:[0,3],min_targets:1,max_targets:1},
        {action:'decision',decision_id:'8',choices:['accept','reject'],max_targets:0},
        {action:'append_note'}, {action:'update_note'}, {action:'delete_note'}, {action:'recall'}, {action:'end_speech'},
    ];
    const cases=[
        ['use_skill_4',{targets:[0,5],helpers:['1']},[/targets\[1\] 收到 5.*\[0,3\]/,/helpers\[0\] 收到 "1".*\[1,2\]/]],
        ['use_skill_4',{targets:[0,0],helpers:[]},[/targets 收到 \[0,0\].*不能重复/,/helpers 收到 \[\].*1 个不同座号/]],
        ['reply_7',{choice:'reject',targets:[3]},[/targets 收到 \[3\].*"reject".*空数组 \[\]/]],
        ['reply_7',{choice:'accept',targets:[]},[/targets 收到 \[\].*至少选择 1 个座号.*\[0,3\]/]],
        ['update_note',{note_id:7,text:'   '},[/note_id 收到 7.*\[1,2\]/,/text 收到 "   ".*非空笔记正文.*200/]],
        ['delete_note',{note_id:7},[/note_id 收到 7.*\[1,2\]/]],
        ['delete_note',{},[/note_id 未提供/]],
        ['delete_note',{note_id:2,text:'无关'},[],{note_id:2}],
        ['update_note',{text:'无编号',id:1},[/note_id 未提供/]],
        ['end_speak',{text:'说完了'},[],{}],
        ['reply_8',{choice:'reject',targets:[3]},[],{choice:'reject'}],
        ['append_note',{note_id:9,text:'新判断'},[],{text:'新判断'}],
        ['update_note',{note_id:1,text:'更新判断',stance:'private-extra'},[],{note_id:1,text:'更新判断'}],
        ['recall',{query:'警选',private_data:{text:'private-extra'}},[],{query:'警选'}],
    ];
    t.mock.method(globalThis,'fetch',async()=>Response.json({id:'mock',model:'mock',created:1,
        choices:[{index:0,finish_reason:'tool_calls',message:{role:'assistant',content:null,
            tool_calls:cases.map(([name,args],i)=>({id:'call_'+i,type:'function',function:{name,arguments:JSON.stringify(args)}}))}}]}));
    const result=await decide({provider:'deepseek',model:'mock',apiKey:'fake-deepseek',reasoningEffort:'off',kind:'decision',
        timeoutMs:5000,observation:JSON.stringify({notes:[{id:1,text:'甲'},{id:2,text:'乙'}],options})});
    assert.ok(result.ok);
    assert.equal(result.calls.length,cases.length);
    assert.doesNotMatch(JSON.stringify(result),/private-extra/);
    for(const [index,[,args,expectations,expectedArgs]] of cases.entries()){
        const call=result.calls[index];
        if (!expectations.length) {
            assert.equal(call.error,undefined);
            assert.deepEqual(call.args,expectedArgs);
        }
        for(const pattern of expectations)assert.match(call.error,pattern,JSON.stringify(args));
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
    await context.route(providerRoutes, async route => {
        const request = route.request();
        const url = new URL(request.url());
        const body = request.postDataJSON();
        const headers = await request.allHeaders();
        const effort = url.href === qwenEndpoint ? ({true:'on',false:'off'})[body.enable_thinking]
            : url.href === xiaomiEndpoint ? ({enabled:'on',disabled:'off'})[body.thinking?.type]
            : body.thinking?.type === 'disabled' ? 'off' : body.reasoning_effort ?? body.reasoning?.effort;
        if (url.href === xiaomiEndpoint) {
            assert.equal(body.tool_choice, 'auto');
            assert.deepEqual(body.tools.map(tool => tool.function.name), ['echo']);
        }
        calls.push({ url: url.href, model: body.model, key: headers.authorization, effort });
        if (scenario === 'pending') return;
        if (scenario === 'network') { await route.abort('failed'); return; }
        if (scenario === 'auth') { await route.fulfill({ status: 401, json: { error: { message: 'denied' } } }); return; }
        const value = scenario === 'wrong input' ? 'wrong' : 'lycan-ready';
        const args = JSON.stringify(scenario === 'missing value' ? {unexpected:true} :
            scenario === 'extra field' ? {value,unexpected:true} : {value});
        if (url.pathname.endsWith('/chat/completions')) {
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
        ['openai', 'gpt-6.2-sol', 'https://api.openai.com/v1/responses', 'low', [['auth','HTTP 401'],['network','网络或跨域失败']]],
        ['openai', 'gpt-6.2-sol', 'https://api.openai.com/v1/responses', 'medium', []],
        ['qwen', 'qwen3.8-flash', qwenEndpoint, 'off', [['wrong input','参数不符']]],
        ['qwen', 'qwen3.8-flash', qwenEndpoint, 'on', [['text','未返回工具调用']]],
        ['xiaomi', 'mimo-v2.6-flash', xiaomiEndpoint, 'off', [['text','未返回工具调用']]],
        ['xiaomi', 'mimo-v2.6-flash', xiaomiEndpoint, 'on', [['wrong input','参数不符']]],
    ];
    for (const [index, [id,model,url,effort,failures]] of profiles.entries()) {
        const label = {off:'关',on:'开'}[effort] ?? effort;
        await addProfile(page,index+1,id,'mock-'+id,{effort:label});
        await button(page,'查看 AI-'+(index+1)).click();
        for (const [mode,expected] of [['valid','验证通过'],['missing value','参数不符'],['extra field','验证通过'],...failures]) {
            scenario = mode;
            const count = calls.length;
            await testConnection.click();
            await status.filter({hasText:expected}).waitFor();
            assert.equal(await status.getAttribute('data-probe-passed'),String(mode==='valid' || mode==='extra field'));
            assert.deepEqual(calls.slice(count), [{ url, model, key:'Bearer mock-'+id, effort }]);
        }
    }
    for (const action of ['close', 'switch', 'language']) {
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
        else if (action === 'language') await page.locator('#tool-language').click();
        else await tool('帮助').click();
        await stopped;
        if(action==='close') await page.locator('#tool-handle').click();
        await tool('AI 管理').click();
        await button(page,'查看 AI-1').waitFor();
        assert.equal(await status.count(),0);
    }
});

test('two empty AI tab labels still select separate panels with mouse and keyboard',async t=>{
    const {origin,context}=await openReleaseBrowser(t);
    const page=await context.newPage();
    await page.route('**/assets/ui-locales-*.js',async route=>{
        const response=await route.fetch();
        const body=(await response.text()).replaceAll('房间调度','').replaceAll('AI 配置','');
        await route.fulfill({response,body});
    });
    await page.goto(origin+'/#/lobby?panel=ai');
    const profiles=page.locator('[data-tab="profiles"]'), dispatch=page.locator('[data-tab="dispatch"]');
    await page.locator('.manager .library').waitFor();
    for(const item of [profiles,dispatch])assert.equal((await item.innerText()).trim(),'');
    await dispatch.click();
    await page.locator('.manager .dispatcher').waitFor();
    assert.equal(await dispatch.getAttribute('aria-selected'),'true');
    await dispatch.press('ArrowRight');
    await page.locator('.manager .library').waitFor();
    assert.equal(await profiles.getAttribute('aria-selected'),'true');
});

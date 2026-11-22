import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import test from 'node:test';
import { chromium } from 'playwright-core';
import { roles } from '../src/data/roles.ts';
import { previewTemplateId, templates } from '../src/data/templates.ts';
import { checkGuide } from './guide-catalog.mjs';

const dist = new URL('../build/dist/', import.meta.url);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' };

test('static navigation, cold lobby assets and isolated provider tools in Edge', async t => {
    const server = createServer(async (request, response) => {
        const path = new URL(request.url, 'http://localhost').pathname;
        if (path !== '/' && !/^\/assets\/[\w.-]+$/.test(path)) { response.writeHead(404).end(); return; }
        const file = path === '/' ? 'index.html' : path.slice(1);
        try {
            const data = await readFile(new URL(file, dist));
            response.writeHead(200, { 'content-type': types[extname(file)] }).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
    t.after(() => new Promise(done => server.close(done)));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch({ channel: 'msedge' });
    t.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(10000);
    const assets = new Set();
    page.on('response', response => {
        const url = new URL(response.url());
        if (url.pathname.startsWith('/assets/')) assets.add(url.pathname);
    });
    await page.goto(origin + '/#/lobby', { waitUntil: 'networkidle' });
    await page.getByRole('link', { name: '查看牌桌' }).waitFor();
    assert.equal(page.workers().length, 0);
    const sizes = {};
    for (const path of assets) {
        assert.match(path, /^\/assets\/(index-[\w-]+\.(js|css)|(mark|moonridge)-[\w-]+\.svg)$/);
        sizes[basename(path)] = brotliCompressSync(await readFile(new URL(path.slice(1), dist))).length;
    }
    assert.deepEqual(Object.keys(sizes).map(name => extname(name)).sort(), ['.css', '.js', '.svg', '.svg']);
    const total = Object.values(sizes).reduce((sum, bytes) => sum + bytes, 0);
    console.log(JSON.stringify({ browser: 'Edge ' + browser.version(), coldLobbyBrotliBytes: sizes, total }));
    assert.ok(total <= 150 * 1024);
    const template = templates[previewTemplateId];
    assert.equal(await page.locator('.room-card h2').innerText(), template.name);
    assert.equal(await page.locator('.room-copy > p:not(.kicker)').innerText(),
        template.deck.map(([id]) => roles[id].name).join('、') + '同桌。');
    const specs = await page.locator('.specs span').allInnerTexts();
    assert.equal(specs[0], template.players + ' 个座位');
    await page.getByRole('link', { name: '查看牌桌' }).click();
    await page.getByRole('heading', { name: template.name }).waitFor();
    assert.equal(await page.locator('.page-heading p').innerText(),
        ['示例牌桌', template.players + ' 席', ...specs.slice(1)].join(' · '));
    await page.goBack();
    await page.getByRole('heading', { name: '游戏大厅' }).waitFor();
    await page.goForward();
    const seatNumbers = (await page.locator('.seat strong').allInnerTexts()).map(label => parseInt(label, 10));
    assert.deepEqual(seatNumbers.sort((a, b) => a - b), Array.from({ length: template.players }, (_, i) => i));
    for (const [route, title] of [['login', '狼人杀'], ['lobby', '游戏大厅'], ['table', template.name], ['replay', '对局复盘']]) {
        await page.goto(origin + '/#/' + route);
        await page.reload();
        await page.getByRole('heading', { name: title, exact: true }).waitFor();
        assert.equal(await page.title(), '狼人杀');
        assert.equal(await page.getByRole('banner').getByRole('link', { name: '狼人杀 登录' }).innerText(), '狼人杀');
    }
    const rail = page.getByRole('navigation', { name: '侧栏工具' });
    const tool = name => rail.getByRole('link', { name, exact: true });
    const mainNav = page.getByRole('navigation', { name: '主导航' });
    const dialog = page.getByRole('dialog');
    for (const width of [1100, 320, 360]) {
        await t.test('nonmodal tool rail at ' + width + 'px', async () => {
            await page.setViewportSize({ width, height: 500 });
            await page.goto(origin + '/#/table');
            await rail.waitFor();
            const before = await rail.boundingBox();
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            assert.ok(await page.evaluate(() => scrollY > 0));
            assert.deepEqual(await rail.boundingBox(), before);
            await page.evaluate(() => window.scrollTo(0, 0));
            for (const panel of ['帮助', '图鉴', 'AI 管理']) {
                await tool(panel).click();
                await dialog.getByRole('heading', { name: panel }).waitFor();
                await page.reload();
                await dialog.getByRole('heading', { name: panel }).waitFor();
                assert.equal(await dialog.evaluate(el => el.matches(':modal')), false);
                assert.ok(await dialog.getByRole('button', { name: '关闭侧栏' }).evaluate(el => el === document.activeElement));
                const box = await dialog.boundingBox();
                assert.ok(box.x >= 0 && box.x + box.width <= before.x);
                assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
                await page.keyboard.press('Escape');
                await dialog.waitFor({ state: 'detached' });
                assert.ok(await tool(panel).evaluate(el => el === document.activeElement));
                assert.ok(page.url().endsWith('#/table'));
            }
            await tool('帮助').click();
            await tool('图鉴').click();
            await page.locator('.role-card').first().waitFor();
            const pageY = await page.evaluate(() => scrollY);
            await page.locator('.panel-body').hover();
            await page.mouse.wheel(0, 420);
            await page.waitForFunction(() => document.querySelector('.panel-body').scrollTop > 0);
            assert.equal(await page.evaluate(() => scrollY), pageY);
            assert.deepEqual(await rail.boundingBox(), before);
            await page.getByRole('link', { name: '模板图鉴' }).click();
            await page.locator('details summary').first().waitFor();
            assert.equal(await page.locator('.panel-body').evaluate(el => el.scrollTop), 0);
            await mainNav.getByRole('link', { name: '大厅' }).click();
            await page.getByRole('heading', { name: '游戏大厅' }).waitFor();
            assert.ok(page.url().endsWith('#/lobby?panel=guide&section=templates'));
            await page.reload();
            await page.locator('details summary').first().waitFor();
            if (width === 1100) {
                await page.getByRole('link', { name: '查看牌桌' }).click();
                await page.getByRole('heading', { name: template.name, exact: true }).waitFor();
                await page.getByRole('link', { name: '返回大厅' }).click();
                await page.getByRole('heading', { name: '游戏大厅' }).waitFor();
            }
            await page.getByRole('button', { name: '关闭侧栏' }).click();
            await dialog.waitFor({ state: 'detached' });
            assert.ok(await tool('图鉴').evaluate(el => el === document.activeElement));
            await page.goBack();
            await page.locator('details summary').first().waitFor();
            await page.goForward();
            await dialog.waitFor({ state: 'detached' });
            await tool('帮助').click();
            await dialog.getByRole('heading', { name: '帮助' }).waitFor();
            await tool('帮助').click();
            await dialog.waitFor({ state: 'detached' });
            assert.ok(await tool('帮助').evaluate(el => el === document.activeElement));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        });
        await t.test('role detail keyboard, scrolling and dismissal at ' + width + 'px', async () => {
            await page.goto(origin + '/#/table?panel=guide');
            const card = page.locator('[data-role="awakened_wolf_king"]');
            const button = card.getByRole('button', { name: '觉醒狼王' });
            const detail = page.getByRole('dialog', { name: '觉醒狼王', exact: true });
            await card.scrollIntoViewIfNeeded();
            await button.focus();
            const listTop = () => page.locator('.panel-body').evaluate(el => el.scrollTop);
            const offset = await listTop();
            assert.ok(offset > 0);
            await page.keyboard.press('Enter');
            await detail.waitFor();
            const close = detail.getByRole('button', { name: '关闭角色详情' });
            const reading = detail.getByRole('region', { name: '角色详情' });
            assert.ok(await close.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Shift+Tab');
            assert.ok(await reading.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Tab');
            assert.ok(await close.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Tab');
            await page.keyboard.press('End');
            await page.waitForFunction(() => document.querySelector('.detail-body').scrollTop > 0);
            const box = await detail.boundingBox();
            assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= 500);
            assert.ok(await reading.evaluate(el => el.scrollWidth <= el.clientWidth));
            await page.keyboard.press('Escape');
            await detail.waitFor({ state: 'detached' });
            assert.ok(await button.evaluate(el => el === document.activeElement));
            assert.equal(await listTop(), offset);
            assert.ok(page.url().endsWith('#/table?panel=guide'));
            await page.keyboard.press('Space');
            await detail.waitFor();
            await page.mouse.click(2, 2);
            await detail.waitFor({ state: 'detached' });
            assert.ok(await button.evaluate(el => el === document.activeElement));
            // Hit the portrait, outside the role name's text.
            await card.click({ position: { x: 15, y: 36 } });
            await detail.waitFor();
            await close.click();
            await detail.waitFor({ state: 'detached' });
            await page.keyboard.press('Escape');
            await dialog.waitFor({ state: 'detached' });
            assert.ok(await tool('图鉴').evaluate(el => el === document.activeElement));
        });
    }

    await t.test('offline guide matches the role dictionary and all built-in decks', async () => {
        await page.goto(origin + '/#/login?panel=guide');
        await page.locator('.role-card').first().waitFor();
        await page.context().setOffline(true);
        try {
            await checkGuide(page);
            await page.goBack();
            await page.locator('.role-card').first().waitFor();
            await page.goForward();
            await page.locator('details summary').first().waitFor();
        } finally { await page.context().setOffline(false); }
    });

    // Intercept only vendor requests, using synthetic credentials throughout this suite.
    const context = page.context();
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

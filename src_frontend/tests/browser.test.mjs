import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import test from 'node:test';
import { checkGuide } from './guide-catalog.mjs';
import { dist, openReleaseBrowser } from './release-browser.mjs';

async function readCardDiagonal(art) {
    const screenshot = await art.screenshot({ scale: 'css' });
    return art.evaluate(async (_, png) => {
        const image = new Image();
        image.src = 'data:image/png;base64,' + png;
        await image.decode();
        const { width, height } = image;
        const ctx = new OffscreenCanvas(width, height).getContext('2d');
        ctx.drawImage(image, 0, 0);
        const pixels = ctx.getImageData(0, 0, width, height).data;
        const samples = [];
        for (let y = 6; y < height - 6; y++) {
            const x = Math.round(y * width / height);
            const start = (y * width + x - 2) * 4;
            samples.push(...pixels.subarray(start, start + 5 * 4));
        }
        return samples;
    }, screenshot.toString('base64'));
}

test('release navigation, cold lobby assets and offline guide in Edge', async t => {
    const { origin, context } = await openReleaseBrowser(t);
    const page = await context.newPage();
    const assets = new Set();
    page.on('response', response => {
        const url = new URL(response.url());
        if (url.pathname.startsWith('/assets/')) assets.add(url.pathname);
    });
    await page.goto(origin + '/#/lobby', { waitUntil: 'networkidle' });
    await page.getByRole('button', { name: '注册并进入大厅' }).waitFor();
    assert.equal(page.workers().length, 0);
    const sizes = {};
    for (const path of assets) {
        assert.match(path, /^\/assets\/(?:[\w-]+\.js|index-[\w-]+\.css|(?:mark|moonridge)-[\w-]+\.svg)$/);
        sizes[basename(path)] = brotliCompressSync(await readFile(new URL(path.slice(1), dist))).length;
    }
    assert.deepEqual([...new Set(Object.keys(sizes).map(name => extname(name)))].sort(), ['.css', '.js', '.svg']);
    const total = Object.values(sizes).reduce((sum, bytes) => sum + bytes, 0);
    console.log(JSON.stringify({ browser: 'Edge ' + context.browser().version(), coldLobbyBrotliBytes: sizes, total }));
    assert.ok(total <= 150 * 1024);
    for (const [route, title] of [['login', '狼人杀'], ['lobby', '狼人杀'], ['table', '狼人杀'], ['replay', '对局复盘']]) {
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
    const underline = locator => locator.evaluate(el => getComputedStyle(el).borderBottom);
    const navUnderline = await underline(mainNav.locator('[aria-current="page"]'));
    for (const width of [1920, 1100, 320, 360]) {
        await t.test('nonmodal tool rail at ' + width + 'px', async () => {
            await page.setViewportSize({ width, height: 500 });
            await page.goto(origin + '/#/table');
            await rail.waitFor();
            const before = await rail.boundingBox();
            const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth);
            assert.equal(viewportWidth - (before.x + before.width), width <= 700 ? 4 : 10);
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            assert.equal(await page.evaluate(() => scrollY), await page.evaluate(() => Math.max(0, document.scrollingElement.scrollHeight - innerHeight)));
            assert.deepEqual(await rail.boundingBox(), before);
            await page.evaluate(() => window.scrollTo(0, 0));
            for (const panel of ['帮助', '图鉴', 'AI 管理']) {
                await tool(panel).click();
                await dialog.getByRole('heading', { name: panel }).waitFor();
                await page.reload();
                await dialog.getByRole('heading', { name: panel }).waitFor();
                assert.equal(await dialog.evaluate(el => el.matches(':modal')), false);
                const close = dialog.getByRole('button', { name: '关闭侧栏' });
                assert.ok(await close.evaluate(el => el === document.activeElement));
                assert.equal(await close.evaluate(el => getComputedStyle(el).borderBottomWidth), '0px');
                assert.equal(await underline(tool(panel)), navUnderline);
                if (panel === '帮助') {
                    const questions = page.getByRole('list', { name: '帮助主题' }).getByRole('listitem');
                    const answers = ['选服注册', '测试直连', 'Esc'];
                    assert.equal(await questions.count(), answers.length);
                    for (const [index, row] of (await questions.all()).entries()) {
                        const button = row.getByRole('button');
                        const title = await button.innerText();
                        await row.hover();
                        assert.notEqual(await row.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
                        await row.click({ position: { x: 3, y: 6 } });
                        const help = page.getByRole('dialog', { name: title, exact: true });
                        assert.ok(await help.evaluate(el => el.matches(':modal')));
                        assert.ok((await help.getByRole('region', { name: '帮助详情' }).innerText()).includes(answers[index]));
                        await page.keyboard.press('Escape');
                        await help.waitFor({ state: 'detached' });
                        assert.ok(await button.evaluate(el => el === document.activeElement));
                    }
                }
                if (panel === 'AI 管理') {
                    assert.equal(await underline(dialog.getByLabel('厂商')), navUnderline);
                    const submit = dialog.getByRole('button', { name: '测试直连' });
                    assert.ok(await submit.isDisabled());
                    assert.equal(await submit.evaluate(el => getComputedStyle(el).borderBottomStyle), 'dashed');
                    await dialog.getByLabel('临时 API Key').fill('mock-style-check');
                    assert.equal(await underline(submit), navUnderline);
                }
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
            const entry = page.getByRole('list', { name: '模板图鉴' }).getByRole('listitem').first();
            await entry.hover();
            assert.notEqual(await entry.evaluate(el => getComputedStyle(el).backgroundColor), 'rgba(0, 0, 0, 0)');
            const templateButton = entry.getByRole('button');
            const templateTitle = await templateButton.innerText();
            await templateButton.focus();
            await page.keyboard.press('Enter');
            const sheet = page.getByRole('dialog', { name: templateTitle, exact: true });
            await sheet.getByRole('list', { name: '房间规则' }).waitFor();
            assert.ok(await sheet.evaluate(el => el.scrollWidth <= el.clientWidth));
            await page.mouse.click(2, 2);
            await sheet.waitFor({ state: 'detached' });
            assert.ok(await templateButton.evaluate(el => el === document.activeElement));
            assert.equal(await page.locator('.panel-body').evaluate(el => el.scrollTop), 0);
            await mainNav.getByRole('link', { name: '大厅' }).click();
            await page.getByRole('heading', { name: '狼人杀' }).waitFor();
            assert.ok(page.url().endsWith('#/lobby?panel=guide&section=templates'));
            await page.reload();
            await page.getByRole('list', { name: '模板图鉴' }).getByRole('button').first().waitFor();

            await page.getByRole('button', { name: '关闭侧栏' }).click();
            await dialog.waitFor({ state: 'detached' });
            assert.ok(await tool('图鉴').evaluate(el => el === document.activeElement));
            await page.goBack();
            await page.getByRole('list', { name: '模板图鉴' }).getByRole('button').first().waitFor();
            await page.goForward();
            await dialog.waitFor({ state: 'detached' });
            await tool('帮助').click();
            await dialog.getByRole('heading', { name: '帮助' }).waitFor();
            await tool('帮助').click();
            await dialog.waitFor({ state: 'detached' });
            assert.ok(await tool('帮助').evaluate(el => el === document.activeElement));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        });
        await t.test('role detail keyboard, scrolling and dismissal at ' + width + 'px', async t => {
            const page = await context.newPage();
            t.after(() => page.close());
            await page.setViewportSize({ width, height: 500 });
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
            assert.equal(await close.evaluate(el => getComputedStyle(el).borderBottomWidth), '0px');
            const reading = detail.getByRole('region', { name: '角色详情' });
            const art = await detail.locator('.role-art').boundingBox();
            const summary = await detail.locator('.ability').boundingBox();
            const modal = await detail.boundingBox();
            assert.equal(modal.width, Math.min(800, width - 24));
            if (width <= 580) {
                assert.deepEqual([art.width, art.height], [168, 252]);
                assert.ok(art.y + art.height <= summary.y);
                assert.ok(Math.abs(art.x + art.width / 2 - (summary.x + summary.width / 2)) <= 1);
            } else {
                assert.deepEqual([art.width, art.height], [240, 360]);
                assert.ok(art.x + art.width <= summary.x);
            }
            assert.ok(await close.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Shift+Tab');
            assert.ok(await reading.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Tab');
            assert.ok(await close.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Tab');
            if (await reading.evaluate(el => el.scrollHeight > el.clientHeight)) {
                await page.keyboard.press('End');
                await page.waitForFunction(() => document.querySelector('.detail-body').scrollTop > 0);
            }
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
            // Reactivate the restored opener before the native close event is delivered.
            await detail.evaluate(async node => {
                const closed = new Promise(resolve => node.addEventListener('close', resolve, { once: true }));
                node.close();
                document.activeElement.click();
                await closed;
            });
            assert.equal(await detail.count(), 1, 'A queued close must not dismiss the reopened card');
            assert.ok(await close.evaluate(el => el === document.activeElement));
            await page.mouse.click(2, 2);
            await detail.waitFor({ state: 'detached' });
            assert.ok(await button.evaluate(el => el === document.activeElement));
            // Hit the portrait, outside the role name's text.
            await card.click({ position: { x: 15, y: 36 } });
            await detail.waitFor();
            await close.click();
            await detail.waitFor({ state: 'detached' });
            await page.keyboard.press('Escape');
            await page.locator('#tool-panel').waitFor({ state: 'detached' });
            assert.ok(await page.locator('#tool-guide').evaluate(el => el === document.activeElement));
        });
    }

    await t.test('witch detail paints the same card on first open and reopen', async t => {
        const guide = await context.newPage();
        t.after(() => guide.close());
        await guide.setViewportSize({ width: 1440, height: 900 });
        await guide.goto(origin + '/#/login?panel=guide');
        const witch = guide.getByRole('button', { name: '女巫', exact: true });
        const detail = guide.getByRole('dialog', { name: '女巫', exact: true });
        await witch.scrollIntoViewIfNeeded();
        await guide.locator('.role-card[data-role="witch"] img').evaluate(img => img.decode());
        await witch.click();
        const art = detail.locator('.role-art');
        const waitForPortrait = () => guide.waitForFunction(() => {
            const art = document.querySelector('.catalog-detail .role-art');
            return art && /\/witch-[\w-]+\.png/.test(getComputedStyle(art).backgroundImage);
        });
        await waitForPortrait();
        const first = await readCardDiagonal(art);
        for (let i = 0; i < 3; i++) {
            await detail.getByRole('button', { name: '关闭角色详情' }).click();
            await detail.waitFor({ state: 'detached' });
            await witch.click();
            await waitForPortrait();
            const next = await readCardDiagonal(art);
            assert.equal(next.length, first.length);
            // Allow minor resampling differences. The reported seam shifts a channel by up to 34.
            assert.ok(next.every((value, index) => Math.abs(value - first[index]) <= 8),
                'A visible seam appeared along the portrait diagonal');
        }
    });

    await t.test('wheel on the modal backdrop and browser Back preserve the table and tool focus', async t => {
        const guide = await context.newPage();
        t.after(() => guide.close());
        await guide.setViewportSize({ width: 360, height: 500 });
        await guide.goto(origin + '/#/table');
        const tool = guide.locator('#tool-guide');
        await tool.click();
        await guide.locator('[data-role="witch"] button').click();
        const y = await guide.evaluate(() => scrollY);

        const wheel = guide.evaluate(() => new Promise(resolve => {
            window.addEventListener('wheel', () => requestAnimationFrame(() => requestAnimationFrame(resolve)), { once: true });
        }));
        await guide.mouse.move(2, 2);
        await guide.mouse.wheel(0, 340);
        await wheel;
        assert.equal(await guide.evaluate(() => scrollY), y);
        await guide.goBack();
        await guide.locator('#tool-panel').waitFor({ state: 'detached' });
        assert.ok(await tool.evaluate(el => el === document.activeElement));
        assert.equal(await guide.evaluate(() => scrollY), y);
    });

    await t.test('offline guide matches the role dictionary and all built-in decks', async t => {
        const page = await context.newPage();
        t.after(() => page.close());
        await page.goto(origin + '/#/login?panel=guide');
        const previews = page.locator('.role-card .role-art img');
        await previews.first().waitFor();
        await previews.evaluateAll(images => Promise.all(images.map(img => img.decode())));
        const requested = await page.evaluate(() => performance.getEntriesByType('resource').map(entry => entry.name));
        assert.ok(requested.every(url => !url.endsWith('.png')), 'Opening the role list must not download full-size PNGs');
        await page.locator('#role-emblem-sheet symbol').first().waitFor({ state: 'attached' });
        await page.context().setOffline(true);
        try {
            await checkGuide(page);
            await page.goBack();
            await page.locator('.role-card').first().waitFor();
            await page.goForward();
            await page.getByRole('list', { name: '模板图鉴' }).getByRole('button').first().waitFor();
        } finally { await page.context().setOffline(false); }
    });
});

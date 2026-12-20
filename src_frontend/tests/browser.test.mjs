import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { basename, extname } from 'node:path';
import { brotliCompressSync } from 'node:zlib';
import test from 'node:test';
import { FRONTEND_VERSION } from '../src/data/version.ts';
import { mirrorRoom } from './fixtures/mirror-room.mjs';
import { checkGuide } from './guide-catalog.mjs';
import { dist, openReleaseBrowser } from './release-browser.mjs';

async function checkTabFrame(tab) {
    const frame=await tab.evaluate(async el=>{
        await Promise.all(el.getAnimations({subtree:true}).map(animation=>animation.finished));
        const corners=getComputedStyle(el,'::after');
        return {mask:corners.maskImage, opacity:corners.opacity, position:corners.position, height:el.getBoundingClientRect().height,
            border:getComputedStyle(el).borderBottomWidth};
    });
    assert.notEqual(frame.mask,'none');
    assert.equal(frame.opacity,'1');
    assert.equal(frame.position,'absolute');
    assert.equal(frame.border,'0px');
    assert.ok(frame.height>=44);
}

async function readCardDiagonal(art) {
    const screenshot = await art.screenshot({ scale: 'css', animations: 'disabled' });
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
    const covers = [...assets].filter(path => path.endsWith('.webp'));
    assert.equal(covers.length, 2);
    let portraitBytes = 0;
    for (const path of covers) {
        assert.match(path, /^\/assets\/(?:wolf_beauty|mirror_maiden)-[\w-]+\.webp$/);
        portraitBytes += (await readFile(new URL(path.slice(1), dist))).length;
        assets.delete(path);
    }
    assert.ok(portraitBytes <= 320 * 1024);
    for (const path of assets) {
        // The lobby, gallery and court share SectionTitle. Count its extracted CSS in the cold budget.
        assert.match(path, /^\/assets\/(?:[\w-]+\.js|(?:index|DetailDialog|SectionTitle)-[\w-]+\.css|mark-[\w-]+\.svg)$/);
        sizes[basename(path)] = brotliCompressSync(await readFile(new URL(path.slice(1), dist))).length;
    }
    assert.deepEqual([...new Set(Object.keys(sizes).map(name => extname(name)))].sort(), ['.css', '.js', '.svg']);
    const total = Object.values(sizes).reduce((sum, bytes) => sum + bytes, 0);
    console.log(JSON.stringify({ browser: 'Edge ' + context.browser().version(), coldLobbyBrotliBytes: sizes, total, portraitBytes }));
    assert.ok(total <= 150 * 1024);
    await t.test('registration options and avatar previews work at desktop and phone widths', async () => {
        for (const width of [1280, 320]) {
            await page.setViewportSize({ width, height: 720 });
            await page.reload();
            const advanced = page.getByText('高级注册选项', {exact:true});
            const admin = page.getByLabel('注册为管理员'), bot = page.getByLabel('注册为 Bot');
            await advanced.waitFor();
            assert.ok(!await admin.isVisible() && !await bot.isVisible());
            await advanced.press('Enter');
            assert.ok(!await admin.isChecked() && !await bot.isChecked());
            assert.equal(await admin.evaluate(el => getComputedStyle(el).appearance), 'none');
            await bot.check();
            assert.notEqual(await bot.evaluate(el => getComputedStyle(el, '::before').content), 'none');
            await advanced.click();
            assert.ok(!await bot.isVisible());
            await advanced.click();
            assert.ok(await bot.isChecked() && !await admin.isChecked());
            await bot.uncheck();

            const trigger = page.getByRole('button', {name:/选择头像$/});
            const picker = page.getByRole('dialog', {name:'选择头像'});
            const choice = name => picker.getByRole('button', {name, exact:true});
            await trigger.press('Enter');
            assert.equal(await choice('自动').getAttribute('aria-pressed'), 'true');
            const previews = await picker.locator('button use').evaluateAll(nodes => nodes.map(n => n.getAttribute('href').split('#')[1]));
            assert.equal(new Set(previews).size, 30);
            assert.deepEqual(previews.slice(0,6), ['owl', 'hare', 'fox', 'deer', 'finch', 'bear']);
            const reserved = picker.getByRole('region', {name:'AI 预留头像'});
            assert.equal(await reserved.count(), 0);
            assert.ok(await picker.evaluate(el => el.matches(':modal') && el.scrollWidth <= el.clientWidth));
            const portrait = choice('指南针');
            const href = await portrait.locator('use').getAttribute('href');
            await portrait.press('Space');
            await picker.waitFor({state:'hidden'});
            assert.equal(await trigger.locator('use').getAttribute('href'), href);
            assert.ok(await trigger.evaluate(el => el === document.activeElement));

            await trigger.click();
            assert.equal(await portrait.getAttribute('aria-pressed'), 'true');
            await choice('鹿').focus();
            await page.keyboard.press('Escape');
            await picker.waitFor({state:'hidden'});
            assert.ok(await trigger.evaluate(el => el === document.activeElement));
            await trigger.click();
            await choice('关闭头像选择').click();
            await picker.waitFor({state:'hidden'});
            assert.equal(await trigger.locator('use').getAttribute('href'), href);

            await bot.check();
            await trigger.click();
            assert.deepEqual(await reserved.getByRole('button').allTextContents(),
                ['GPT', 'Claude', 'DeepSeek', 'Gemini', 'Qwen', 'Mistral', '小米 MiMo']);
            await choice('Claude').press('Enter');
            await bot.uncheck();
            assert.match(await trigger.innerText(), /Claude/);
            assert.match(await trigger.locator('use').getAttribute('href'), /#claude$/);
            await trigger.click();
            assert.equal(await reserved.count(), 0);
            await page.keyboard.press('Escape');
            await bot.check();
            await trigger.click();
            assert.equal(await choice('Claude').getAttribute('aria-pressed'), 'true');
            await page.keyboard.press('Escape');
            await bot.uncheck();
            await trigger.click();
            await choice('自动').click();
            assert.match(await trigger.innerText(), /自动/);
            assert.equal(await trigger.locator('use').count(), 0);
        }
    });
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
    assert.equal(await mainNav.locator('[aria-current="page"]').innerText(), '复盘');
    await page.locator('.prism-depth.subtle svg').waitFor();
    for (const width of [1920, 1100, 320, 360]) {
        await t.test('nonmodal tool rail at ' + width + 'px', async () => {
            await page.setViewportSize({ width, height: 500 });
            await page.goto(origin + '/#/table');
            const handle=page.locator('#tool-handle');
            await rail.waitFor({state:'hidden'});
            const edge = await handle.boundingBox();
            assert.ok(edge.width>=44 && edge.height>=44);
            await handle.click();
            await rail.waitFor();
            await rail.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
            const before = await rail.boundingBox();
            const viewportWidth = await page.evaluate(() => document.documentElement.clientWidth);
            assert.ok(await handle.isHidden());
            assert.equal(before.x,edge.x);
            assert.ok(before.height>edge.height && before.width>edge.width);
            assert.equal(before.y,width<=700 ? 0 : (500-before.height)/2);
            assert.ok(await tool('帮助').evaluate(el=>el===document.activeElement));
            await rail.getByRole('button',{name:'收起工具'}).click();
            await page.locator('#tool-handle:focus').waitFor();
            assert.deepEqual(await handle.boundingBox(),edge);
            assert.ok(await rail.isHidden());
            await handle.click();
            await rail.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
            await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
            assert.equal(await page.evaluate(() => scrollY), await page.evaluate(() => Math.max(0, document.scrollingElement.scrollHeight - innerHeight)));
            assert.deepEqual(await rail.boundingBox(), before);
            await page.evaluate(() => window.scrollTo(0, 0));
            const main = page.locator('main');
            const background = await main.boundingBox();
            for (const panel of ['帮助', '图鉴', 'AI 管理']) {
                await tool(panel).click();
                await dialog.getByRole('heading', { name: panel }).waitFor();
                assert.deepEqual(await main.boundingBox(), background);
                await page.reload();
                await dialog.getByRole('heading', { name: panel }).waitFor();
                assert.equal(await dialog.evaluate(el => el.matches(':modal')), false);
                const close = dialog.getByRole('button', { name: '关闭侧栏' });
                assert.ok(await close.evaluate(el => el === document.activeElement));
                assert.equal(await tool(panel).getAttribute('aria-expanded'),'true');
                assert.equal(await tool(panel).getAttribute('aria-controls'),'tool-panel');
                if (panel === '帮助') {
                    const questions = page.getByRole('list', { name: '帮助主题' }).getByRole('listitem');
                    const answers = ['选服注册', '测试联通', 'Esc'];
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
                    const add = dialog.getByRole('button',{name:'新增 AI',exact:true});
                    await add.waitFor();
                    assert.equal(await dialog.getByRole('button',{name:'临时直连'}).count(),0);
                    await dialog.getByRole('tab',{name:'房间调度'}).click();
                    await dialog.getByText('请先到「AI 配置」添加 AI。',{exact:true}).waitFor();
                    await checkTabFrame(dialog.getByRole('tab',{selected:true}));
                    assert.equal(await dialog.getByRole('tabpanel').getByRole('button').count(),0);
                    await dialog.getByRole('tab',{name:'AI 配置'}).click();
                    await add.click();
                    await dialog.getByLabel('AI 昵称').waitFor();
                }
                const box = await dialog.boundingBox();
                assert.ok(box.x >= before.x + before.width && box.x + box.width <= viewportWidth);
                assert.ok(await dialog.evaluate(el => el.scrollWidth <= el.clientWidth));
                await page.keyboard.press('Escape');
                await dialog.waitFor({ state: 'detached' });
                assert.deepEqual(await main.boundingBox(), background);
                assert.ok(await handle.evaluate(el => el === document.activeElement));
                await handle.click();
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
            await checkTabFrame(page.locator('.guide-nav [aria-current=page]').filter({hasText:'模板图鉴'}));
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
            assert.ok(await handle.evaluate(el => el === document.activeElement));
            await page.goBack();
            await page.getByRole('list', { name: '模板图鉴' }).getByRole('button').first().waitFor();
            await page.goForward();
            await dialog.waitFor({ state: 'detached' });
            await handle.click();
            await tool('帮助').click();
            await dialog.getByRole('heading', { name: '帮助' }).waitFor();
            await tool('帮助').click();
            await dialog.waitFor({ state: 'detached' });
            assert.ok(await handle.evaluate(el => el === document.activeElement));
            assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
        });
        await t.test('role detail keyboard, scrolling and dismissal at ' + width + 'px', async t => {
            const page = await context.newPage();
            t.after(() => page.close());
            const height = width === 1100 ? 330 : 500;
            await page.setViewportSize({ width, height });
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
            const viewport = await reading.boundingBox();
            const closeBox = await close.boundingBox();
            assert.equal(modal.width, Math.min(1200, width - 24));
            assert.ok(closeBox.width >= 44 && closeBox.height >= 44);
            if (width <= 700) {
                assert.ok(art.width >= viewport.width - 2 && art.height > 140);
                assert.ok(art.y + art.height <= summary.y);
            } else {
                assert.ok(art.y >= 0 && art.y < modal.y, 'The portrait rises above the panel inside the viewport');
                assert.ok(Math.abs(art.y + art.height - modal.y - modal.height) < 1);
                assert.ok(art.width >= modal.width*.48 && art.width <= modal.width*.53);
                assert.ok(art.x + art.width <= summary.x);
                // A mask on the scrolling text can clip the absolute stage without changing its bounds.
                const samples = await readCardDiagonal(detail.locator('.role-art'));
                assert.ok(samples.filter((value, i) => i % 4 === 0 && value > 180).length > 30,
                    'The white wolf portrait must be painted beside long skill descriptions');
            }
            assert.ok(await close.evaluate(el => el === document.activeElement));
            const strip = detail.locator('.strip');
            assert.match(await strip.evaluate(el=>getComputedStyle(el).maskImage), /linear-gradient/);
            if (width > 700) assert.ok((await strip.boundingBox()).x >= art.x + art.width);
            await strip.hover();
            await page.mouse.wheel(0, -600);
            await page.waitForFunction(() => {
                const current = document.querySelector('.thumb[aria-current]');
                return current.getBoundingClientRect().left > current.parentElement.getBoundingClientRect().right;
            });
            await page.keyboard.press('Shift+Tab');
            assert.ok(await detail.locator('.thumb[aria-current=true]').evaluate(el => {
                const thumb = el.getBoundingClientRect(), viewport = el.parentElement.getBoundingClientRect();
                return el === document.activeElement && thumb.left >= viewport.left - 1 && thumb.right <= viewport.right + 1;
            }));
            await page.keyboard.press('Tab');
            assert.ok(await close.evaluate(el => el === document.activeElement));
            await page.keyboard.press('Tab');
            assert.ok(await reading.evaluate(el => el.scrollHeight > el.clientHeight));
            await page.keyboard.press('End');
            await page.waitForFunction(() => {
                const region = document.activeElement;
                const play = region.querySelector('.reference-play')?.getBoundingClientRect();
                const visible = region.getBoundingClientRect();
                // End scrolls asynchronously. Rounded scroll metrics can match a frame before the text is visible.
                return region.scrollTop + region.clientHeight >= region.scrollHeight - 1 && play &&
                    play.top >= visible.top && play.bottom <= visible.bottom + 1;
            });
            const scrolledArt = await detail.locator('.role-art').boundingBox();
            if (width > 700) assert.ok(Math.abs(scrolledArt.y - art.y) < 1);
            else assert.ok(scrolledArt.y + scrolledArt.height <= viewport.y);
            assert.deepEqual(await close.boundingBox(), closeBox);
            await page.keyboard.press('ArrowRight');
            const gallery = page.locator('dialog.gallery');
            assert.notEqual(await gallery.getAttribute('aria-label'),'觉醒狼王');
            assert.equal(await gallery.locator('.folio').evaluate(el => el.scrollTop),0);
            assert.deepEqual(await gallery.boundingBox(),modal);
            await gallery.getByRole('button',{name:'上一个角色'}).click();
            await detail.waitFor();
            await detail.getByRole('button',{name:'下一个角色'}).click();
            await page.keyboard.press('ArrowLeft');
            await detail.getByRole('button',{name:'切换至猎人',exact:true}).click();
            assert.equal(await gallery.getAttribute('aria-label'),'猎人');
            await gallery.getByRole('button',{name:'切换至觉醒狼王',exact:true}).click();
            await detail.waitFor();
            const box = await detail.boundingBox();
            assert.ok(box.x >= 0 && box.x + box.width <= width && box.y >= 0 && box.y + box.height <= height);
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
            if (width === 1920) {
                await page.getByRole('button', { name: '平民', exact: true }).click();
                const villager = page.getByRole('dialog', { name: '平民', exact: true });
                await villager.getByText('无原生技能', { exact: true }).waitFor();
                const shortText = villager.getByRole('region', { name: '角色详情' });
                assert.ok(await shortText.evaluate(el => el.scrollHeight === el.clientHeight));
                await page.keyboard.press('Escape');
                await villager.waitFor({ state: 'detached' });
            }
            await page.keyboard.press('Escape');
            await page.locator('#tool-panel').waitFor({ state: 'detached' });
            assert.ok(await page.locator('#tool-handle').evaluate(el => el === document.activeElement));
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

    await t.test('guide overlays preserve page and card positions with and without a page scrollbar', async t => {
        const visibleBars = await openReleaseBrowser(t, {}, { ignoreDefaultArgs: ['--hide-scrollbars'] });
        const guide = await visibleBars.context.newPage();
        const tool = guide.locator('#tool-guide');
        const card = guide.locator('[data-role="witch"] button');
        const detail = guide.getByRole('dialog', { name: '女巫', exact: true });
        const layers = guide.locator('main, .header-inner, #tool-rail, #tool-panel, .panel-body, [data-role="witch"]');
        const geometry = () => layers.evaluateAll(nodes => nodes.map(el => [el.getBoundingClientRect().toJSON(), el.scrollTop]));
        for (const [width, height] of [[360, 400], [1100, 1000]]) {
            await guide.setViewportSize({ width, height });
            await guide.goto(visibleBars.origin + '/#/table');
            await guide.getByRole('button', { name: '注册并进入大厅' }).waitFor();
            // Login now scrolls internally. Give the document its own overflow for the gutter test.
            await guide.addStyleTag({ content: `
                html::-webkit-scrollbar { width: 16px; }
                @media (max-height:400px) {body {min-height:calc(100dvh + 100px);}}
            ` });
            await guide.evaluate(() => scrollTo(0, 80));
            const y = await guide.evaluate(() => scrollY);
            assert.equal(y > 0, height === 400);
            assert.equal(await guide.evaluate(() => innerWidth > document.documentElement.clientWidth), y > 0);
            const pageLayout = await geometry();
            await guide.locator('#tool-handle').click();
            await tool.click();
            await card.scrollIntoViewIfNeeded();
            // Measure the dock after its opening slide, before opening the detail.
            await guide.locator('#tool-rail').evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
            const panelLayout = await geometry();
            await card.click();
            await detail.waitFor();
            assert.deepEqual(await geometry(), panelLayout);
            assert.equal(await guide.evaluate(() => scrollY), y);

            const wheel = guide.evaluate(() => new Promise(resolve => {
                window.addEventListener('wheel', () => requestAnimationFrame(() => requestAnimationFrame(resolve)), { once: true });
            }));
            await guide.mouse.move(2, 2);
            await guide.mouse.wheel(0, 340);
            await wheel;
            await guide.keyboard.press('Escape');
            await detail.waitFor({ state: 'detached' });
            assert.deepEqual(await geometry(), panelLayout);
            assert.equal(await guide.evaluate(() => scrollY), y);
            assert.ok(await card.evaluate(el => el === document.activeElement));
            await card.press('Enter');
            await detail.waitFor();
            await guide.goBack();
            await guide.locator('#tool-panel').waitFor({ state: 'detached' });
            assert.ok(await guide.locator("#tool-handle").evaluate(el => el === document.activeElement));
            assert.deepEqual(await geometry(), pageLayout);
            assert.equal(await guide.evaluate(() => scrollY), y);
        }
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

test('portrait cover, motion preference and failure fallback in Edge', async t => {
    const { origin, context } = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.setViewportSize({width:360, height:640});
    await page.emulateMedia({reducedMotion:'reduce'});
    await page.goto(origin, {waitUntil:'networkidle'});
    const urls = await page.locator('.mirror image').evaluateAll(nodes => nodes.map(n => n.href.baseVal));
    assert.equal(urls.length,2);
    const sizes = await Promise.all(urls.map(async url => (await readFile(new URL(new URL(url,origin).pathname.slice(1),dist))).length));
    assert.ok(sizes[0] + sizes[1] <= 160 * 1024);
    assert.equal(await page.locator('.mirror').evaluate(el => el.getAnimations({subtree:true}).length),0);
    assert.equal(await page.locator('#cover-guide').count(),0);
    const guide = page.locator('#tool-guide');
    const rail = page.getByRole('navigation',{name:'侧栏工具'});
    const handle=page.locator('#tool-handle');
    const before = await handle.boundingBox();
    assert.equal(await rail.isVisible(),false);
    await handle.press('Enter');
    await guide.press('Enter');
    await page.getByRole('button',{name:'关闭侧栏'}).waitFor();
    assert.ok(await handle.isHidden() && await rail.isVisible());
    await page.getByRole('button',{name:'关闭侧栏'}).click();
    await page.locator('#tool-handle:focus').waitFor();
    assert.deepEqual(await handle.boundingBox(),before);
    await page.route('**/*.webp',route => route.abort());
    await page.reload();
    const enter = page.getByRole('button',{name:'进入游戏',exact:true});
    await enter.evaluate(el => {el.click();el.click();});
    const server = page.getByLabel('游戏服务器');
    await server.waitFor();
    assert.equal(await server.count(),1);
    await page.getByRole('button',{name:'返回封面'}).click();
    assert.ok(await enter.evaluate(el=>el === document.activeElement));
    await enter.press('Enter');
    assert.ok(await server.evaluate(el=>el === document.activeElement));
    for (const view of ['lobby','table']) {
        await page.goto(origin + '/#/' + view);
        await page.locator('.main-nav [aria-current=page]').waitFor();
        await page.getByRole('button',{name:'返回封面'}).press('Enter');
        await page.locator('#enter-game:focus').waitFor();
        assert.ok(page.url().endsWith('#/login'));
    }
});

test('cover fits the viewport and expanded login scrolls independently on a short touch screen', async t => {
    const {origin,context} = await openReleaseBrowser(t,{hasTouch:true,reducedMotion:'reduce'});
    const page = await context.newPage();
    await page.goto(origin);
    const enter = page.getByRole('button',{name:'进入游戏',exact:true});
    const title = page.getByRole('heading',{name:'狼人杀'});
    await enter.waitFor();
    for (const [width,height] of [[1920,810],[1280,720],[768,1024],[390,844],[844,390],[320,400]]) {
        await page.setViewportSize({width,height});
        const logo = await title.boundingBox(), gate = await enter.boundingBox();
        assert.ok(logo.y >= 0 && logo.y + logo.height < gate.y);
        assert.ok(gate.width >= 44 && gate.height >= 44 && gate.y + gate.height <= height);
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth &&
            document.documentElement.scrollHeight <= innerHeight));
    }
    await enter.tap();
    const server = page.getByLabel('游戏服务器');
    await server.selectOption('custom');
    await page.getByLabel('服务器地址').fill('mirror.'.repeat(13) + 'example.test');
    await page.getByText('高级注册选项',{exact:true}).tap();
    await page.getByText('使用已有身份凭据',{exact:true}).tap();
    const submit = page.getByRole('button',{name:'使用凭据登录'});
    await submit.scrollIntoViewIfNeeded();
    const box = await submit.boundingBox();
    assert.ok(box.height >= 44 && box.y >= 0 && box.y + box.height <= 400);
    assert.ok(await page.locator('.login-plane').evaluate(el => el.scrollTop > 0 && !scrollY &&
        el.scrollWidth === el.clientWidth));
    await page.getByRole('button',{name:'返回封面'}).tap();
    await page.locator('#enter-game:focus').waitFor();
});

test('expired automatic login keeps the form and error off the cover', async t => {
    const { origin, context } = await openReleaseBrowser(t);
    const page = await context.newPage();
    const endpoint = origin.replace('http:', 'ws:') + '/ws/game';
    await page.routeWebSocket(endpoint, socket => {
        socket.onMessage(data => {
            const { op, request_id } = JSON.parse(String(data));
            socket.send(JSON.stringify({op, request_id, ok:false, error:'invalid_credentials'}));
        });
        socket.send(JSON.stringify({event:'hello', connection_id:'1', max_message_bytes:8192, max_chat_codepoints:500, max_chat_bytes:2048}));
    });
    await page.goto(origin);
    await page.evaluate(endpoint => {
        sessionStorage.setItem('lycan:server',endpoint);
        sessionStorage.setItem('lycan:user:' + endpoint,'123');
        sessionStorage.setItem(JSON.stringify(['lycan:human',endpoint,'123']),
            JSON.stringify({user_id:'123',token:'a'.repeat(64),recordingKey:'test'}));
    }, endpoint);
    await page.reload();
    await page.getByText('临时身份已失效，请重新注册',{exact:true}).waitFor();
    await page.getByLabel('昵称').waitFor();
    await page.setViewportSize({width:320,height:400});
    const form = page.locator('.login-card');
    const before = await form.boundingBox();
    const dismiss=page.getByRole('button',{name:'关闭提示'});
    assert.equal(await dismiss.evaluate(el=>getComputedStyle(el).borderWidth),'0px');
    const hit=await dismiss.boundingBox();
    assert.ok(hit.width>=44 && hit.height>=44);
    await dismiss.click();
    assert.deepEqual(await form.boundingBox(),before);
    assert.equal(await page.getByRole('status').count(),0);
    await page.getByRole('button',{name:'返回封面'}).click();
    await page.locator('#enter-game:focus').waitFor();
    assert.equal(await page.getByRole('status').count(),0);
});

test('guide retains a distinct emblem when both illustration sizes fail', async t => {
    const { origin, context } = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.route(/\/witch-[\w-]+\.(?:webp|png)$/,route => route.abort());
    await page.goto(origin + '/#/login?panel=guide');
    await page.locator('[data-role="witch"] .fallback').waitFor();
    await page.getByRole('button',{name:'女巫', exact:true}).click();
    const stage = page.locator('.stage .missing .role-emblem');
    assert.equal(await stage.locator('use').getAttribute('href'),'#witch');
    assert.ok((await stage.boundingBox()).width > 120);
});

test('wide cover upgrades both decoded textures and falls back when WebP is unavailable', async t => {
    const {origin,context} = await openReleaseBrowser(t,{viewport:{width:1920,height:1080}});
    const page = await context.newPage();
    await page.goto(origin);
    const enter = page.getByRole('button',{name:'进入游戏',exact:true});
    await enter.waitFor();
    const textures = () => page.locator('.mirror image').evaluateAll(nodes=>nodes.map(n=>n.href.baseVal));
    await page.waitForFunction(() => {
        const pairs = performance.getEntriesByType('resource').filter(e=>/\/(wolf_beauty|mirror_maiden)-[\w-]+\.webp$/.test(e.name));
        return new Set(pairs.map(e=>e.name)).size === 4;
    });
    await page.waitForFunction(async () => {
        const widths = await Promise.all([...document.querySelectorAll('.mirror image')].map(async n=>{
            const img = new Image();
            img.src = n.href.baseVal;
            await img.decode();
            return img.naturalWidth;
        }));
        return widths.length === 2 && widths.every(w=>w===1024);
    });
    assert.equal((await textures()).length,2);
    // Opening directly into a panel should defer the two large images until the cover is visible again.
    const enhanced = await textures();
    await page.goto('about:blank');
    await page.goto(origin+'/#/login?panel=guide',{waitUntil:'networkidle'});
    const close = page.getByRole('button',{name:'关闭侧栏'});
    await close.waitFor();
    const initial = await textures();
    assert.equal(initial.length,2);
    assert.ok(initial.every(url => !enhanced.includes(url)));
    await close.click();
    await page.waitForFunction(urls => [...document.querySelectorAll('.mirror image')].every(n=>urls.includes(n.href.baseVal)), enhanced);
    assert.deepEqual(await textures(),enhanced);
    await page.route('**/*.webp',route=>route.abort());
    await page.reload();
    await page.waitForFunction(()=>document.querySelectorAll('.mirror image[href$=".png"]').length===2);
    await enter.click();
    await page.getByLabel('游戏服务器').waitFor();
});

test('touch navigation separates horizontal illustration swipes from vertical reading', {timeout:30000}, async t => {
    const { origin, context } = await openReleaseBrowser(t, {
        hasTouch:true, reducedMotion:'reduce', viewport:{width:390,height:670},
    });
    const page = await context.newPage();
    await page.goto(origin + '/#/login?panel=guide');
    await page.getByRole('button',{ name:'觉醒狼王', exact:true }).tap();
    const gallery = page.locator('dialog.gallery');
    await gallery.waitFor();
    const client = await context.newCDPSession(page);
    const swipe = async (x,y,dx,dy) => {
        for (let i = 0; i <= 12; i++) {
            await client.send('Input.dispatchTouchEvent',{
                type:i ? 'touchMove' : 'touchStart',
                touchPoints:[{x:x+dx*i/12,y:y+dy*i/12}],
            });
        }
        await client.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    };
    const role = () => gallery.getAttribute('aria-label');
    await swipe(260,180,-150,0);
    assert.notEqual(await role(),'觉醒狼王');
    await swipe(120,180,150,0);
    assert.equal(await role(),'觉醒狼王');
    const settled = gallery.locator('.folio').evaluate(el=>new Promise(resolve=>el.addEventListener('scrollend',()=>resolve(true),{once:true})));
    await swipe(166,415,0,-172);
    // A tap during kinetic scrolling stops the fling rather than activating the arrow.
    await settled;
    assert.equal(await role(),'觉醒狼王');
    assert.ok(await gallery.locator('.folio').evaluate(el=>el.scrollTop>0));
    await gallery.getByRole('button',{name:'上一个角色'}).tap();
    assert.notEqual(await role(),'觉醒狼王');
    assert.equal(await gallery.locator('.folio').evaluate(el=>el.scrollTop),0);

    // The tablet portrait sits to the left of the scrolling text column.
    await page.setViewportSize({width:820,height:1180});
    const art=await gallery.locator('.stage').boundingBox();
    await swipe(art.x+art.width*.75,art.y+art.height/2,-150,0);
    assert.equal(await role(),'觉醒狼王');
});

test('cover keeps one cast and reverses the shard transition, gallery arrows have separate targets', async t=>{
    const {origin,context}=await openReleaseBrowser(t,{viewport:{width:1280,height:800},reducedMotion:'no-preference'});
    const page=await context.newPage();
    await page.goto(origin,{waitUntil:'networkidle'});
    const mirror=await page.locator('.mirror svg').elementHandle();
    assert.equal(await page.locator('.mirror use[href$="-cast"]').count(),1);
    // Changing inherited properties repaints the SVG lights in Edge even when their bounds stay fixed.
    const lightVariables = () => mirror.evaluate(svg => {
        const style = getComputedStyle(svg.querySelector('.glints ellipse'));
        return Object.fromEntries([...style].filter(key => key.startsWith('--')).map(key => [key, style.getPropertyValue(key)]));
    });
    const initialLight = await lightVariables();
    if (await page.evaluate(()=>matchMedia('(hover:hover)').matches)){
        const portrait = page.locator('.mirror .portrait-layer');
        const still = await portrait.boundingBox();
        const pan = await page.evaluate(async()=>{
            const samples=[];
            const stage=document.querySelector('.mirror');
            const layers=stage.querySelectorAll('.shards, .facets, .flare');
            for(const x of [230,640,1140,90]){
                // Coalescing must preserve the last sample and an ongoing sweep must never restart a CSS ease.
                for (const clientX of [18,x]) window.dispatchEvent(new PointerEvent('pointermove',{pointerType:'mouse',clientX,clientY:400}));
                await new Promise(requestAnimationFrame);
                const offset = parseFloat(getComputedStyle(stage.querySelector('.pan')).translate);
                const reflections = [...layers].map(layer => parseFloat(getComputedStyle(layer).translate));
                samples.push([offset,reflections,(x/innerWidth-.5)*15]);
            }
            return samples;
        });
        assert.ok(pan.every(([x,layers,expected])=>Math.abs(x-expected)<.01 &&
            layers.every(dx=>Math.abs(dx+expected*1.7)<.01)),JSON.stringify(pan));
        assert.deepEqual(await lightVariables(), initialLight, 'pointer motion must not invalidate the lights');
        await page.mouse.move(5,20);
        await page.waitForFunction(()=>parseFloat(getComputedStyle(document.querySelector('.mirror .pan')).translate)<0);
        assert.deepEqual(await portrait.boundingBox(), still, 'only loose reflections follow the pointer');
        await page.setViewportSize({width:390,height:800});
        await page.waitForFunction(()=>[...document.querySelectorAll('.mirror :is(.pan, .shards, .facets, .flare)')]
            .every(layer => getComputedStyle(layer).translate === 'none'));
        await page.setViewportSize({width:1280,height:800});
    }
    const enter=page.getByRole('button',{name:'进入游戏',exact:true});
    const back=page.getByRole('button',{name:'返回封面'});
    const castSize=await mirror.boundingBox();
    const title = page.locator('.cover .identity');
    const initialTitle = await title.boundingBox();
    await enter.click();
    // A background zoom or full-screen dimmer can flash even if the final frame is correct.
    const frames = await mirror.evaluate(async svg=>{
        const snapshots=[];
        for(let i=0;i<10;i++){
            await new Promise(requestAnimationFrame);
            const box=svg.getBoundingClientRect();
            snapshots.push([box.width,box.height,getComputedStyle(document.querySelector('.auth-bg'),'::after').content]);
        }
        return snapshots;
    });
    assert.ok(frames.every(([w,h,veil])=>Math.abs(w-castSize.width)<.01 && Math.abs(h-castSize.height)<.01 && veil==='none'));
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.mirror .shards')).opacity==='0');
    assert.deepEqual(await lightVariables(), initialLight, 'opening login must not invalidate the lights');
    const titleWhileHidden = await title.evaluate(el => {
        const { x, y, width, height } = el.getBoundingClientRect();
        return { x, y, width, height };
    });
    assert.deepEqual(titleWhileHidden, initialTitle, 'title keeps its bounds throughout the crossfade');
    await back.click();
    const halfway=await mirror.evaluate(svg=>{
        const shard=svg.querySelector('.shards');
        const transition=shard.getAnimations().find(a=>a.transitionProperty==='opacity');
        if(!transition || !svg.isConnected) return false;
        transition.currentTime=transition.effect.getTiming().duration/2;
        const opacity=Number(getComputedStyle(shard).opacity);
        return opacity>0 && opacity<1;
    });
    assert.ok(halfway,'return must actually interpolate the same mirror');
    assert.deepEqual(await lightVariables(), initialLight, 'returning to the cover must not invalidate the lights');
    // Sample after checking the live transition so a busy renderer cannot finish it while we wait.
    const returningTitle = await title.evaluate(async el => {
        const samples = [];
        for (let n = 0; n < 7; n++) {
            await new Promise(requestAnimationFrame);
            const cover = getComputedStyle(el.closest('.cover'));
            samples.push(cover.visibility === 'visible' ? Number(cover.opacity) : 0);
        }
        return samples;
    });
    assert.ok(returningTitle.at(-1) > 0 && returningTitle.every((v,i) => !i || v >= returningTitle[i-1]));
    const returning=await mirror.boundingBox();
    assert.ok(Math.abs(returning.width-castSize.width)<.01);
    assert.ok(Math.abs(returning.height-castSize.height)<.01);
    await enter.click();
    await back.click();
    await page.waitForFunction(()=>getComputedStyle(document.querySelector('.mirror .shards')).opacity==='1');
    assert.ok(await mirror.evaluate(svg=>svg.isConnected));
    await page.locator('#tool-handle').click();
    await page.locator('#tool-guide').click();
    await page.getByRole('button',{name:'狼美人',exact:true}).click();
    assert.equal(await mirror.evaluate(svg=>getComputedStyle(svg.querySelector('.glints')).animationPlayState),'paused');
    await page.locator('.gallery .stage-art:not(.missing) .seal .halo').waitFor();
    assert.equal(await page.locator('.role-card .halo').count(),0);
    const previous=page.getByRole('button',{name:'上一个角色'});
    const initial=await previous.boundingBox();
    await previous.hover();
    await previous.evaluate(el=>Promise.all(el.getAnimations({subtree:true}).map(a=>a.finished)));
    assert.deepEqual(await previous.boundingBox(),initial);
    await page.getByRole('button',{name:'关闭角色详情'}).click();
    await page.getByRole('button',{name:'白猫',exact:true}).click();
    const seal = page.locator('.gallery .stage-art.missing .seal');
    await seal.locator('.halo').waitFor();
    for(const [width,gap] of [[1280,16],[390,10],[320,10]]){
        await page.setViewportSize({width,height:800});
        // The artwork overshoots the desktop stage, but an emblem must stay centred throughout its own motion.
        const offsets = await seal.evaluate(el=>{
            for (const a of el.parentElement.getAnimations()) a.finish();
            const animations=el.getAnimations();
            const stage=el.closest('.stage').getBoundingClientRect();
            return [125,520,5300].map(t=>{
                for(const a of animations){a.pause();a.currentTime=t;}
                const art=el.getBoundingClientRect();
                return Math.hypot((art.left+art.right-stage.left-stage.right)/2,(art.top+art.bottom-stage.top-stage.bottom)/2);
            });
        });
        assert.ok(offsets.every(d=>d<1),JSON.stringify({width,offsets}));
        const actual=await page.locator('.gallery .arrows').evaluate(el=>{
            const [a,b]=[...el.children].map(item=>item.getBoundingClientRect());
            return [Math.round(b.left-a.right),Math.min(a.width,b.width),Math.min(a.height,b.height)];
        });
        assert.ok(actual[0]>=gap && actual[1]>=44 && actual[2]>=44);
    }
});

test('the result folds beside the audience and never moves the board', async t => {
    const {origin,context} = await openReleaseBrowser(t,{hasTouch:true,reducedMotion:'reduce'});
    for (const watchers of [0,1]) {
        const page = await context.newPage();
        await mirrorRoom(page,origin,{watchers});
        const audience = page.getByRole('button',{name:'观战席',exact:true});
        const result = page.locator('[data-outcome]');
        const toggle = result.locator('summary');
        assert.equal(await result.locator('button').count(),0);
        assert.equal(await result.locator('ol li').count(),6);
        assert.equal(await audience.isEnabled(),!!watchers);
        for (const width of [1440,320,390,768,1100]) {
            await page.setViewportSize({width,height:780});
            await page.waitForFunction(small=>!!document.querySelector('.drawer-tools')===small,width<900);
            const board = page.locator('.live-board');
            const before = await board.boundingBox();
            const dialog=await result.boundingBox(), close=await toggle.boundingBox();
            assert.ok(close.x>dialog.x+dialog.width/2 && close.y<dialog.y+12);
            assert.equal(await result.locator('.fold-body').evaluate(el=>getComputedStyle(el).borderTopWidth),'0px');
            await toggle.tap();
            assert.equal(await toggle.innerText(),'查看上局结果');
            const a = await audience.boundingBox(), b = await toggle.boundingBox();
            assert.ok(a.x+a.width<=b.x && b.x+b.width<=width && Math.abs(a.y-b.y)<1);
            assert.deepEqual(await board.boundingBox(),before);
            if (watchers) {
                await audience.tap();
                const list=page.locator('.watchers');
                await list.waitFor();
                assert.ok((await list.boundingBox()).x>=0);
                assert.equal(await result.evaluate(el=>el.open),false);
                await audience.tap();
            }
            await toggle.press('Space');
            assert.ok(await result.evaluate(el=>el.open));
            assert.deepEqual(await board.boundingBox(),before);
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
        }
        await page.close();
    }
});

test('chat channels stay below the composer, retain drafts and keep judge messages distinct',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',hasTouch:true});
    for (const scene of ['day','wolves']) {
        const page=await context.newPage();
        await mirrorRoom(page,origin,{scene});
        const draft=page.getByLabel('发言内容');
        for (const width of [1440,320]) {
            await page.setViewportSize({width,height:width===320 ? 480 : 820});
            const compact=width===320;
            const lens=await page.locator('.lens').boundingBox();
            const sceneBox=await page.locator('.valley').boundingBox();
            assert.ok(sceneBox.width>=lens.width-1 && sceneBox.height>=lens.height-1);
            await page.getByRole('button',{name:compact?'打开聊天':'展开聊天'}).click();
            const publicTab=page.locator('[data-chat-tab=main]');
            if (scene==='wolves') {
                await page.locator('[data-chat-tab=faction]').click();
                await draft.fill('保留频道草稿');
                if (compact) await publicTab.tap();
                else await publicTab.click();
                assert.equal(await publicTab.getAttribute('aria-pressed'),'true');
                assert.equal(await draft.inputValue(),'');
                assert.ok(await draft.isDisabled());
                await page.locator('[data-chat-tab=faction]').click();
                assert.equal(await draft.inputValue(),'保留频道草稿');
                await checkTabFrame(page.locator('[data-chat-tab=faction]'));
                assert.ok(await page.locator('.chat-tabs').evaluate(el=>el.scrollWidth<=el.clientWidth));
            } else {
                const judge=page.locator('.chat-history li.judge').first();
                await judge.waitFor();
                assert.equal(await judge.evaluate(el=>getComputedStyle(el).borderLeftWidth),'0px');
                assert.equal(await judge.evaluate(el=>getComputedStyle(el,'::before').content),'none');
            }
            const paper=()=>draft.evaluate(el=>{
                const {background,border,color,outline}=getComputedStyle(el);
                return {background,border,color,outline};
            });
            const before=await paper(), board=await page.locator('.live-board').boundingBox();
            await draft.focus();
            assert.deepEqual(await paper(),before);
            assert.deepEqual(await page.locator('.live-board').boundingBox(),board);
            const tabs=await page.locator('.chat-tabs').boundingBox();
            const messages=await page.locator('.chat-history').boundingBox();
            const input=await draft.boundingBox(), send=await page.locator('.composer .send').boundingBox();
            assert.ok(messages.height>50 && messages.y+messages.height<=input.y);
            assert.ok(input.y+input.height<=tabs.y);
            assert.ok(Math.abs(tabs.x-input.x)<2 && tabs.x+tabs.width<=send.x);
            assert.ok(Math.abs(tabs.y-send.y)<2 && Math.abs(input.width-messages.width)<2);
            await page.getByRole('button',{name:compact?'关闭聊天':'收起聊天'}).click();
        }
        await page.close();
    }
});

test('a host change that wraps the phone heading keeps the action button in view',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',viewport:{width:390,height:844}});
    const page=await context.newPage();
    const playerName='W'.repeat(16);
    const room=await mirrorRoom(page,origin,{scene:'night',spectatorHost:true,playerName});
    const heading=page.locator('.table-heading');
    const layout=()=>page.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    await heading.getByText('房主 望月').waitFor();
    await page.locator('.drawer-tools').waitFor();
    await layout();
    const before=await heading.boundingBox();
    room.hostLeaves();
    await heading.getByText('房主 '+playerName).waitFor();
    await layout();
    assert.ok((await heading.boundingBox()).height>before.height);
    const accept=await page.locator('[data-accept]').boundingBox();
    assert.ok(accept.y+accept.height<=page.viewportSize().height);
});

test('landscape phones keep the clock and actions visible while scrolling to the last candidate',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',hasTouch:true});
    const page=await context.newPage();
    const room=await mirrorRoom(page,origin,{scene:'night'});
    const target=page.locator('[data-target-seat="5"]');
    const accept=page.locator('[data-accept]');
    for(const [width,height] of [[844,390],[568,320]]) {
        await page.setViewportSize({width,height});
        await page.locator('.drawer-tools').waitFor();
        await page.evaluate(()=>scrollTo(0,0));
        await target.tap();
        assert.ok(await accept.isEnabled());
        const list=await page.locator('.roster-list').boundingBox();
        const clock=await page.locator('.phase-copy time').boundingBox();
        const confirm=await accept.boundingBox();
        assert.ok(clock.x+clock.width<=list.x && confirm.x+confirm.width<=list.x);
        assert.ok(clock.y>=0 && confirm.y+confirm.height<=height && list.height>=130);
        assert.equal(await page.evaluate(()=>scrollY),0);
        await target.tap();
        assert.ok(await accept.isDisabled());
    }
    room.settle();
    await page.locator('[data-outcome] summary').tap();
    const banner=await page.locator('.members>.judge-slot').boundingBox();
    const audience=await page.locator('.assembly-tools').boundingBox();
    const ready=await page.getByRole('button',{name:'准备',exact:true}).boundingBox();
    assert.ok(banner.x+banner.width<=audience.x,'settlement announcements must leave the audience and result controls clear');
    assert.ok(ready.y+ready.height<=page.viewportSize().height);
});

test('read messages survive replay and settlement while drafts stay with their original audience',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage();
    const room=await mirrorRoom(page,origin,{scene:'day'});
    const open=page.getByRole('button',{name:'展开聊天'});
    const close=page.getByRole('button',{name:'收起聊天'});
    const input=page.getByLabel('发言内容');
    await open.click();
    await page.locator('.chat-history li.mine').waitFor();
    await input.fill('只在本轮公开发言');
    await close.click();
    await page.getByRole('link',{name:'复盘'}).click();
    await page.getByRole('link',{name:'返回牌桌'}).click();
    await open.waitFor();
    assert.equal(await open.locator('b').count(),0);
    await open.click();
    assert.equal(await input.inputValue(),'只在本轮公开发言');
    await close.click();
    room.settle();
    await page.locator('[data-outcome] summary').click();
    assert.equal(await open.locator('b').innerText(),'1','only the final announcement is new');
    await open.click();
    await page.locator('.chat-history li.mine').waitFor();
    assert.equal(await input.getAttribute('placeholder'),'全房可见');
    assert.equal(await input.inputValue(),'');
});

test('settlement while offline keeps read progress but drops the public speech draft',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage();
    const room=await mirrorRoom(page,origin,{scene:'day'});
    const open=page.getByRole('button',{name:'展开聊天'});
    const input=page.getByLabel('发言内容');
    await open.click();
    await page.locator('.chat-history li.mine').waitFor();
    await input.fill('仅供发言时使用');
    await room.disconnect();
    await page.locator('.live-table').waitFor({state:'detached'});
    room.settle();
    await page.locator('[data-outcome] summary').waitFor();
    assert.equal(await open.locator('b').innerText(),'1');
    await open.click();
    assert.equal(await input.getAttribute('placeholder'),'全房可见');
    assert.equal(await input.inputValue(),'');
});

test('overflowing collaboration channels stay inside the chat overlay and keep separate drafts',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce',viewport:{width:1280,height:800}});
    const page=await context.newPage();
    const invitations=['31','32','33','100000000000000001','100000000000000002'];
    await mirrorRoom(page,origin,{scene:'wolves',invitations});
    const seats=page.locator('.live-board .seat');
    const positions=()=>seats.evaluateAll(els=>els.map(el=>el.getBoundingClientRect().toJSON()));
    const before=await positions();
    await page.getByRole('button',{name:'展开聊天'}).click();
    const strip=page.locator('.chat-tabs'), last=strip.getByRole('button').last();
    const widths=await strip.getByRole('button').evaluateAll(els=>els.map(el=>el.clientWidth));
    assert.equal(widths.length,invitations.length+2);
    assert.equal(new Set(widths).size,1);
    assert.ok(await strip.evaluate(el=>el.scrollWidth>el.clientWidth));
    await strip.hover();
    await page.mouse.wheel(0,300);
    await page.waitForFunction(()=>document.querySelector('.chat-tabs').scrollLeft>0);
    await last.click();
    const draft=page.getByLabel('发言内容');
    await draft.fill('只保留在最后一个频道');
    await strip.getByRole('button').first().click();
    assert.equal(await draft.inputValue(),'');
    await last.click();
    assert.equal(await draft.inputValue(),'只保留在最后一个频道');
    await page.getByRole('button',{name:'收起聊天'}).click();
    assert.ok(await strip.isHidden());
    assert.deepEqual(await positions(),before);
    await page.close();
});

test('cover, login and table share glass navigation, one responsive version label and matching control palettes', async t => {
    const {origin, context} = await openReleaseBrowser(t, {viewport:{width:1440,height:930}, reducedMotion:'reduce'});
    const navOffsets = page => page.locator('.brand, .main-nav').evaluateAll(nodes => nodes.map(el => el.getBoundingClientRect().left));
    const paint = el => {
        const {color, backgroundColor, backgroundImage, boxShadow} = getComputedStyle(el);
        return {color, backgroundColor, backgroundImage, boxShadow};
    };
    const login = await context.newPage();
    await login.goto(origin);
    const masthead = await login.locator('.masthead').evaluate(paint);
    const offsets = await navOffsets(login);
    assert.equal(offsets[0], 40);
    await login.setViewportSize({width:2560,height:1080});
    assert.deepEqual(await navOffsets(login), offsets);
    assert.equal(masthead.backgroundColor, 'rgba(0, 0, 0, 0)');
    assert.notEqual(masthead.backgroundImage, 'none');
    assert.notEqual(await login.locator('.masthead').evaluate(el=>getComputedStyle(el).backdropFilter),'none');
    const version=login.getByRole('banner').getByText(FRONTEND_VERSION,{exact:true});
    assert.equal(await login.getByText(FRONTEND_VERSION,{exact:true}).count(),1);
    const nav=await login.locator('.main-nav').boundingBox();
    assert.ok((await version.boundingBox()).x >= nav.x+nav.width);
    await login.getByRole('button', {name:'进入游戏'}).click();
    await login.getByLabel('昵称').fill('望舒');
    assert.deepEqual(await navOffsets(login), offsets);
    assert.deepEqual(await login.locator('.masthead').evaluate(paint), masthead);
    assert.equal(await login.getByText(FRONTEND_VERSION,{exact:true}).count(),1);
    const primary = await login.getByRole('button', {name:'注册并进入大厅'}).evaluate(paint);
    assert.equal(primary.boxShadow,'none');
    for(const [width,height] of [[900,700],[844,390],[390,844],[320,568]]) {
        await login.setViewportSize({width,height});
        assert.equal(await version.isVisible(),width>=900);
        assert.ok(await login.locator('.masthead').evaluate(el=>
            el.offsetHeight===parseFloat(getComputedStyle(el).getPropertyValue('--header-height')) &&
            el.scrollWidth<=el.clientWidth));
    }
    await login.close();

    for (const scene of ['waiting', 'night']) {
        const page = await context.newPage();
        await page.setViewportSize({width:1920,height:1080});
        await mirrorRoom(page, origin, {scene});
        assert.deepEqual(await navOffsets(page), offsets);
        assert.deepEqual(await page.locator('.masthead').evaluate(paint), masthead);
        await checkTabFrame(page.locator('.main-nav [aria-current=page]'));
        assert.ok(await page.getByRole('banner').getByText(FRONTEND_VERSION,{exact:true}).isVisible());
        if (scene === 'night') await page.locator('[data-target-seat="2"]').click();
        const action = page.locator(scene === 'night' ? '[data-accept]' : '[data-op="ready"]');
        assert.deepEqual(await action.evaluate(paint), primary);
        // The highlights on the two tabs slope in opposite directions.
        const left = await page.locator('#tool-handle').evaluate(paint);
        const right = await page.locator('.chat-return').evaluate(paint);
        assert.equal(left.color, right.color);
        assert.equal(left.backgroundColor, right.backgroundColor);
        await page.close();
    }
});

test('shared portrait glass and tool overlays leave seats stable during selection',async t=>{
    const {origin,context}=await openReleaseBrowser(t,{viewport:{width:1440,height:930}});
    for(const options of [{scene:'waiting',count:16,empty:2},{scene:'night'}]){
        const page=await context.newPage();
        await mirrorRoom(page,origin,options);
        const seats=page.locator('.live-board .seat');
        assert.equal(await seats.count(),options.count ?? 6);
        const bounds=()=>seats.evaluateAll(els=>els.map(el=>el.getBoundingClientRect().toJSON()));
        const before=await bounds();
        assert.equal(await seats.locator('.glimmer').count(),0);
        assert.ok(await page.locator('[data-outcome]').count()===0);
        await page.locator('#tool-handle').hover();
        await page.locator('#tool-rail').waitFor();
        assert.ok(await page.locator('#tool-handle').isHidden());
        if(options.empty) await page.mouse.move(700,30);
        else await page.evaluate(()=>window.dispatchEvent(new Event('blur')));
        await page.locator('#tool-rail').waitFor({state:'hidden'});
        if(options.empty){
            assert.equal(await seats.locator('.join').count(),2);
            assert.equal(await seats.locator('.animal use[href$="#gpt"]').count(),1);
            await page.locator('.check-start').click();
            await page.locator('#requirements').waitFor();
            await page.keyboard.press('Escape');
        }else{
            const target=page.locator('[data-target-seat="2"]');
            await target.click();
            assert.equal(await target.getAttribute('aria-pressed'),'true');
            const knowledge=page.locator('.personal-column .table-fold');
            const hand=await page.locator('.personal-sheet').boundingBox();
            const backing=await page.locator('.personal-sheet').evaluate(el=>parseFloat(getComputedStyle(el,'::before').height));
            const action=await page.locator('.turn-slot').boundingBox();
            assert.equal(hand.y,action.y);
            assert.equal(backing,action.height);
            const toggle=await knowledge.locator('summary').boundingBox();
            const portrait=await page.locator('.personal-art .role-art').evaluate(el=>{
                const {clipPath,overflow}=getComputedStyle(el);
                return {clipPath,overflow,fit:getComputedStyle(el.querySelector('img')).objectFit};
            });
            assert.deepEqual(portrait,{clipPath:'none',overflow:'visible',fit:'contain'});
            assert.ok(toggle.y>hand.y+hand.height);
            await knowledge.locator('summary').click();
            await knowledge.locator('.fold-body').waitFor();
            assert.deepEqual(await bounds(),before);
            await knowledge.locator('summary').click();
        }
        assert.deepEqual(await bounds(),before);
        await page.close();
    }
});

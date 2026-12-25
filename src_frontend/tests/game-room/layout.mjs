import assert from 'node:assert/strict';
import test from 'node:test';
import { roles, templates } from '../../src/data/catalog.ts';
import { gameServer } from '../game-server.mjs';
import { openReleaseBrowser } from '../release-browser.mjs';
import { button, configure, createTable, enter, forwardSocket, player, sampleCourt, seatAndReady } from '../room-browser.mjs';

test('every room configuration seats and readies its players using the release UI', {timeout:600000}, async t => {
    const server = await gameServer(t);
    const {context,origin} = await openReleaseBrowser(t);
    const {host,pages,room,presets} = await createTable(context,origin,server.url);
    await host.setViewportSize({width:320,height:680});
    assert.ok(await host.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await button(host,'配牌与房规').click();
    const preset = host.getByLabel('板型',{exact:true});
    await preset.locator('option[value="six_player_open"]').waitFor({state:'attached'});
    await preset.evaluate(el=>{
        for(const key of ['six_player_open','standard','six_player_open']){
            el.value=key;
            el.dispatchEvent(new Event('change',{bubbles:true}));
        }
    });
    await host.getByText(/^已配 6 张/).waitFor();
    assert.equal(await preset.inputValue(),'six_player_open');
    await preset.selectOption('standard');
    await host.getByText(/^已配 12 张/).waitFor();
    const footer=host.locator('.settings-dialog footer');
    const resting=await footer.boundingBox();
    await host.getByText('编辑角色张数',{exact:true}).click();
    const wolves = host.getByRole('spinbutton',{name:'狼人',exact:true});
    await wolves.waitFor();
    assert.deepEqual(await footer.boundingBox(),resting);
    const options = await host.getByLabel('板型',{exact:true}).locator('option:not([value=""])')
        .evaluateAll(items => items.map(item => [item.value, item.text]));
    assert.deepEqual(Object.fromEntries(options), Object.fromEntries(Object.entries(templates).map(([key, item]) => [key, item.name])));
    const labels = await host.locator('.role-counts label').allTextContents();
    assert.deepEqual(labels.sort(), Object.values(roles).map(role => role.name).sort());
    await wolves.fill('-1');
    await button(host,'应用配牌与房规').click();
    await host.getByRole('dialog',{name:'配牌与房规'}).getByRole('status').filter({hasText:'deck.werewolf'}).waitFor();
    assert.equal(await wolves.getAttribute('aria-invalid'),'true');
    assert.ok(await wolves.evaluate(el=>document.activeElement===el));
    assert.ok(await host.locator('.settings-dialog').evaluate(el=>el.scrollWidth<=el.clientWidth &&
        el.querySelector('footer').getBoundingClientRect().bottom<=window.innerHeight));
    await wolves.fill('0');
    assert.equal(await wolves.getAttribute('aria-invalid'),'false');
    const counts = host.getByText('编辑角色张数',{exact:true});
    await counts.click();
    await button(host,'应用配牌与房规').click();
    const invalidDeck = host.getByRole('dialog',{name:'配牌与房规'}).getByRole('status').filter({hasText:'至少需要一名好人和一名狼人'});
    await invalidDeck.waitFor();
    assert.ok(await counts.evaluate(el=>document.activeElement===el && el.parentElement.open));
    assert.equal(await counts.getAttribute('aria-describedby'),await invalidDeck.getAttribute('id'));
    await wolves.fill('4');
    await invalidDeck.waitFor({state:'detached'});
    assert.equal(await counts.getAttribute('aria-describedby'),null);
    await button(host,'关闭配置').click();
    await host.setViewportSize({width:1280,height:800});
    for (const key of [...presets,'custom']) {
        await configure(host,key === 'custom' ? 'awakened_witch' : key,key === 'custom');
        const count = await host.locator('.seat-wrap').count();
        // A peer can still show the previous preset's ready state after the host acknowledges the change.
        await Promise.all(pages.slice(0,count).map(page=>page.locator('.live-table[data-preset="'+key+'"]').waitFor()));
        await seatAndReady(pages,count);
        await button(host,'开始发牌').waitFor();
        console.log('Room ready:', key, count);
    }
    await button(pages[0],'退座观战').click();
    const contender = await player(context,origin,server.url,'候补');
    await enter(contender,room);
    let submitted = 0;
    let release;
    const both = new Promise(resolve => {release = resolve;});
    for (const p of [pages[0], contender]) {
        await forwardSocket(p,server.url,server.url,async m => {
            if (m.data?.action === 'sit' && m.data.seat === 0) {
                if (++submitted === 2) release();
                await both;
            }
        });
        await p.reload();
        await p.locator('[data-sit="0"]').waitFor();
    }
    await Promise.all([pages[0],contender].map(p => p.locator('[data-sit="0"]').click()));
    await host.waitForFunction(() => document.querySelectorAll('.seat-wrap .status').length === 12 &&
        Array.from(document.querySelectorAll('.seat-wrap .status')).every(el=>el.textContent!=='空座'));
    await Promise.race([pages[0],contender].map(p => button(p,'准备').waitFor()));
    const winner = await button(pages[0],'准备').isVisible() ? pages[0] : contender;
    const loser = winner === contender ? pages[0] : contender;
    await loser.getByRole('status').filter({hasText:/席|座/}).waitFor();
    await button(winner,'准备').click();
    await button(host,'开始发牌').waitFor();
    await host.reload();
    await button(host,'开始发牌').click();
    await host.locator('[data-running="true"]').waitFor();
    host.once('dialog', dialog=>dialog.accept());
    await button(host,'房间管理').click();
    await button(host,'离开房间').click();
    await host.getByRole('heading',{name:'游戏大厅'}).waitFor();
    await pages[1].waitForFunction(() => !document.querySelector('.page-heading')?.textContent.includes('房主 观战房主'));
});

test('opening conditions and ready responses keep seat and control geometry',async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const page=await player(context,origin,server.url,'镜岚');
    await page.locator('.prism-depth.subtle svg').waitFor();
    assert.equal(await page.locator('.live-lobby .atmosphere').count(),0);
    await button(page,'创建房间').click();
    await page.locator('.prism-depth:not(.subtle) svg').waitFor();
    await page.locator('[data-sit="0"]').click();
    await button(page,'准备').waitFor();
    const trigger=button(page,'开局条件');
    for(const [width,height] of [[1440,930],[1100,750],[320,568]]) {
        await page.setViewportSize({width,height});
        await page.waitForFunction(n=>!!document.querySelector('.drawer-tools')===n,width<900);
        await page.evaluate(()=>document.fonts.ready.then(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))));
        await sampleCourt(page,'.seat-wrap,.check-start,.room-controls button,.astrolabe',async()=>{
            await trigger.click();
            const pop=page.locator('#requirements');
            await pop.waitFor();
            const rect=await pop.boundingBox();
            assert.ok(rect.x>=0 && rect.y>=0 && rect.x+rect.width<=width+1);
            await page.keyboard.press('Escape');
            await pop.waitFor({state:'hidden'});
            await button(page,'准备').click();
            await button(page,'取消准备').click();
            await button(page,'准备').waitFor();
        });
    }
});

test('sixteen occupied playing seats remain selectable at all table widths', {timeout:150000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const {host,pages,room}=await createTable(context,origin,server.url);
    const seats=[host,...pages];
    for(const name of ['十三区','十四区','十五区']) {
        const guest=await player(context,origin,server.url,name);
        await enter(guest,room); seats.push(guest);
    }
    await configure(host,'standard');
    await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    await host.getByRole('spinbutton',{name:'平民',exact:true}).fill('7');
    await host.getByRole('spinbutton',{name:'孤独少女',exact:true}).fill('1');
    await button(host,'应用配牌与房规').click(); await host.locator('[data-preset="custom"]').waitFor();
    await button(host,'关闭配置').click();
    await seatAndReady(seats,16);
    await button(host,'开始发牌').click(); await host.locator('[data-step="idol"]').waitFor();
    const roles=await Promise.all(seats.map(page=>page.locator('[data-hand]').getAttribute('data-hand')));
    const page=seats[roles.indexOf('lonely_maiden')];
    const card=page.locator('[data-skill="choose_idol"]'), target=page.locator('[data-target-seat]').last();
    assert.equal(await page.locator('.live-board .seat:not(.vacant)').count(),16);
    assert.equal(await page.locator('.watcher').count(),0);
    for(const [width,height] of [[1440,800],[1100,800],[768,800],[320,800],[320,568]]) {
        await page.setViewportSize({width,height});
        await page.evaluate(()=>window.scrollTo(0,0));
        const places=await page.locator('.live-board .seat-wrap').evaluateAll(nodes=>nodes.map(el=>Number(el.dataset.place)));
        assert.deepEqual(places,Array.from({length:16},(_,i)=>i));
        if(width>=1100) {
            const [west,east]=await page.locator('.wing').evaluateAll(nodes=>nodes.map(el=>el.getBoundingClientRect().toJSON()));
            const dial=await page.locator('.astrolabe').boundingBox();
            assert.ok(west.right <= dial.x && east.left >= dial.x+dial.width);
        }
        await page.waitForFunction(compact=>!!document.querySelector('.drawer-tools')===compact,width<900);
        const gear=button(page,'配牌与房规');
        const hit=await gear.boundingBox(), icon=await gear.locator('svg').boundingBox();
        assert.ok(hit.width>=44 && hit.height>=44);
        assert.deepEqual([icon.width,icon.height],[20,20]);
        await target.scrollIntoViewIfNeeded();
        await sampleCourt(page,'.wing,.roster-list,.seat-wrap,.seat-hit,.turn-controls button',()=>target.click());
        assert.ok(await card.locator('[data-accept]').isEnabled());
        assert.ok(await page.locator('.seat-wrap .face').evaluateAll(labels=>labels.every(label=>
            label.getBoundingClientRect().bottom <= label.closest('.seat').getBoundingClientRect().bottom+1
        )), 'a role label falls through the seat into the row gap');
        const accept=await card.locator('[data-accept]').boundingBox();
        assert.ok(accept.y>=0 && accept.y+accept.height<=height+1,'confirmation is clipped at '+width+'×'+height+': '+JSON.stringify(accept));
        if(width<900) {
            const list=await page.locator('.roster-list').boundingBox();
            assert.ok(list.height>=100 && list.y+list.height<=(await card.boundingBox()).y+1,'action card covers scrollable seats');
            const seat=await page.locator('.seat-wrap').first().boundingBox();
            assert.ok(list.height>=seat.height+10,'the roster must fit a complete row including the board inset');
        }
        await target.click(); assert.ok(await card.locator('[data-accept]').isDisabled());
        const roster=await page.locator('.members').boundingBox(), turn=await card.boundingBox();
        assert.ok(turn.y+turn.height<=roster.y+1 || roster.y+roster.height<=turn.y+1);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await target.click(); await card.locator('[data-accept]').click();
    await page.locator('[data-submit-state="accepted"]').waitFor();
});

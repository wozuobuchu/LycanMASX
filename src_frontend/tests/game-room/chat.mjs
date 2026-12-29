import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gameServer, readGameWindow } from '../game-server.mjs';
import { openReleaseBrowser } from '../release-browser.mjs';
import { openChat, button, configure, createTable, currentSpeaker, enter, forwardSocket, player, sampleCourt, seatAndReady } from '../room-browser.mjs';

test('room tools overlay the same table and chat signatures survive seat changes', {timeout:90000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t,{hasTouch:true});
    const name='春·鹿', host=await player(context,origin,server.url,name,{avatar:'Gemini', selectAsBot:true});
    const registeredId = BigInt(await host.locator('.player-identity [data-user-id]').getAttribute('data-user-id'));
    assert.equal((registeredId >> 57n) & 1n, 0n);
    assert.equal(await host.locator('#tool-handle').getAttribute('aria-expanded'),'false');
    assert.ok(await host.locator('#tool-guide').isHidden());
    await button(host,'创建房间').click(); await host.locator('.live-table').waitFor();
    const room=await host.locator('.live-table').getAttribute('data-room');
    const guest=await player(context,origin,server.url,'读者',{avatar:'水獭'}); await enter(guest,room);
    const watch=button(host,'观战席');
    await watch.click();
    assert.match(await host.getByRole('article',{name:'观战席 读者',exact:true}).locator('.animal use').getAttribute('href'), /#otter$/);
    const myAvatar=await host.getByRole('article',{name:'观战席 '+name,exact:true}).locator('.animal use').getAttribute('href');
    // A hover preview never took focus, so dismissing it must leave the pinned audience intact.
    await host.locator('#tool-handle').hover();
    await host.locator('#tool-rail').waitFor();
    await host.keyboard.press('Escape');
    await host.locator('#tool-rail').waitFor({state:'hidden'});
    assert.ok(await watch.evaluate(el=>el===document.activeElement));
    assert.equal(await watch.getAttribute('aria-expanded'),'true');
    await watch.click();
    // Both surfaces can also be pinned by keyboard without an outside pointer event.
    await host.locator('#tool-handle').press('Enter');
    await host.locator('#tool-rail').waitFor();
    await watch.press('Enter');
    assert.equal(await watch.getAttribute('aria-expanded'),'true');
    await host.keyboard.press('Escape');
    await host.locator('#tool-rail').waitFor({state:'hidden'});
    assert.ok(await watch.evaluate(el=>el===document.activeElement));
    assert.equal(await watch.getAttribute('aria-expanded'),'true');
    await host.keyboard.press('Escape');
    assert.equal(await watch.getAttribute('aria-expanded'),'false');
    assert.ok(await button(host,'展开聊天').isVisible());
    await openChat(host);
    assert.ok(await button(guest,'展开聊天').isVisible());
    const input=host.getByLabel('发言内容');
    const layout=await host.locator('.live-board').boundingBox();
    await input.fill('未提交的草稿');
    await input.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
    const growing=await input.boundingBox();
    assert.ok(growing.height>70);
    const tabs=await host.locator('.chat-tabs').boundingBox();
    assert.ok(tabs.y>=(await button(host,'固定聊天').boundingBox()).y+44);
    assert.ok(growing.y+growing.height<=tabs.y);
    await button(host,'收起聊天').click();
    assert.ok(await button(host,'展开聊天').evaluate(el=>el===document.activeElement));
    assert.deepEqual(await host.locator('.live-board').boundingBox(),layout);
    await button(host,'展开聊天').click();
    assert.ok(await host.locator('[data-chat-tab="main"]').evaluate(el=>el===document.activeElement));
    assert.equal(await input.inputValue(),'未提交的草稿');
    await input.fill('');
    assert.equal(await input.getAttribute('placeholder'),'全房可见');
    const avatar=myAvatar;
    assert.match(avatar, /#gemini$/);
    for (const [index,seat] of [null,0,3].entries()) {
        const label=seat===null ? '观战' : seat+' 号席';
        if(seat!==null) await button(host,'收起聊天').click();
        if(seat!==null) {
            await host.locator('[data-sit="'+seat+'"]').click();
            await guest.getByRole('article',{name:label+' '+name,exact:true}).waitFor();
        }
        const body='消息·'+index;
        await openChat(host,true);
        await input.fill(body); await input.press('Enter');
        // Each connection receives its own push independently of the request receipt.
        await Promise.all([host,guest].map(page=>page.locator('.chat-history').getByText(body,{exact:true}).waitFor()));
    }
    for(const page of [host,guest]) {
        assert.deepEqual(await page.locator('li.chat .byline span').allTextContents(),['观战','0 号席','3 号席']);
        assert.deepEqual(await page.locator('li.chat .byline strong').allTextContents(),Array(3).fill(name));
        assert.deepEqual(await page.locator('.chat-avatar use').evaluateAll(els=>els.map(el=>el.getAttribute('href'))),Array(3).fill(avatar));
        assert.equal(await page.locator('li.mine').count(),page===host ? 3 : 0);
        assert.equal(await page.getByRole('article',{name:'3 号席 '+name,exact:true}).locator('.animal use').getAttribute('href'),avatar);
    }

    assert.equal(await button(host,'注销身份').count(),0);
    const handle=host.locator('#tool-handle'), rail=host.locator('#tool-rail'), panel=host.locator('#tool-panel');
    // The native popover, toolbar and a pinned chat can overlap when navigating by keyboard.
    await handle.click();
    await host.locator('#tool-help').click();
    await panel.waitFor();
    await button(host,'房间管理').press('Enter');
    const operations=host.locator('#room-operations');
    await operations.waitFor();
    await host.keyboard.press('Escape');
    await operations.waitFor({state:'hidden'});
    assert.ok(await panel.isVisible(),'the first Escape closes only the native popover');
    await input.focus();
    await host.keyboard.press('Escape');
    await panel.waitFor({state:'detached'});
    await host.waitForFunction(()=>document.activeElement?.id==='tool-handle');
    assert.ok(await input.isVisible(),'the second Escape closes only the tools');
    await input.press('Escape');
    assert.ok(await button(host,'展开聊天').evaluate(el=>el===document.activeElement));
    await openChat(host,true);
    // Settle the composer before comparing scroll positions across tool panels.
    await input.blur();
    await input.evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
    async function geometry() {
        return host.evaluate(()=>{
            const box=sel=>{const r=document.querySelector(sel).getBoundingClientRect(); return [r.x,r.y,r.width,r.height];};
            const board=document.querySelector('.live-board'), log=document.querySelector('.chat-history');
            return [box('.live-board'),box('.chat-column'),board.clientWidth,getComputedStyle(board).gridTemplateColumns,
                document.querySelector('.members').scrollTop,log.scrollTop,window.scrollY];
        });
    }
    for(const width of [1440,768,320]) {
        await host.setViewportSize({width,height:800});
        await host.waitForFunction(compact=>!!document.querySelector('.drawer-tools')===compact,width<900);
        await host.mouse.move(1,1); await host.evaluate(()=>scrollTo(0,0));
        await rail.waitFor({state:'hidden'});
        await host.locator('.chat-column').evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
        let before=await geometry();
        if(width===1440) {
            await handle.hover(); await rail.waitFor();
            await host.mouse.move(1,1); await rail.waitFor({state:'hidden'});
            await handle.hover();
        } else if(width===768) {
            // Shift+Tab from the dock reaches the preceding interactive table control.
            await handle.evaluate(el=>el.focus({preventScroll:true}));
            await host.keyboard.press('Shift+Tab');
            assert.ok(await host.locator('main').evaluate(el=>el.contains(document.activeElement)));
            await host.keyboard.press('Tab');
            assert.ok(await handle.evaluate(el=>el===document.activeElement));
            // Tabbing to the preceding member can scroll it into view. Measure immediately before opening.
            before=await geometry();
            await host.keyboard.press('Enter');
        } else await handle.tap();
        await rail.waitFor();
        assert.equal(await panel.count(),0);
        assert.deepEqual(await geometry(),before);
        await host.locator('#tool-guide').click(); await panel.getByRole('list',{name:'角色图鉴'}).waitFor();
        await panel.hover(); assert.ok(await rail.isVisible());
        assert.deepEqual(await geometry(),before);
        await panel.getByRole('list',{name:'角色图鉴'}).getByRole('button').first().click();
        await host.locator('dialog:modal').waitFor();
        assert.deepEqual(await geometry(),before);
        await host.keyboard.press('Escape'); await host.locator('dialog:modal').waitFor({state:'detached'});
        assert.ok(await panel.isVisible());
        assert.deepEqual(await geometry(),before);
        if(width===768) await host.mouse.click(2,2);
        else await host.keyboard.press('Escape');
        await rail.waitFor({state:'hidden'}); await panel.waitFor({state:'detached'});
        assert.deepEqual(await geometry(),before);
    }
    await button(host,'打开聊天').tap();
    await input.fill('收起后发言'); await button(host,'发送发言').tap();
    await guest.getByText('收起后发言',{exact:true}).waitFor();
    await button(host,'关闭聊天').tap();
    await host.locator('[data-sit="2"]').tap();
    await guest.getByRole('article',{name:'2 号席 '+name,exact:true}).waitFor();
    await button(host,'房间管理').click(); await button(host,'离开房间').click();
    await host.getByRole('heading',{name:'游戏大厅'}).waitFor();
    await handle.tap(); assert.ok(await host.locator('#tool-guide').isVisible());
    await guest.locator('.chat-history .system').filter({hasText:name+' 离开了房间'}).waitFor();
});

test('sixteen members use the responsive table, private channels and role-specific menus', {timeout:240000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const {host,pages,room}=await createTable(context,origin,server.url);
    const admin=await context.newPage();
    await admin.goto(origin);
    await button(admin,'进入游戏').click();
    await admin.getByLabel('游戏服务器').selectOption('custom');
    await admin.getByLabel('服务器地址').fill('127.0.0.1');
    await admin.getByLabel('端口').fill(new URL(server.url).port);
    await admin.getByText('使用已有身份凭据',{exact:true}).click();
    await admin.getByLabel('用户 ID').fill(server.admin.user_id);
    await admin.getByLabel('身份令牌',{exact:true}).fill(server.admin.token);
    await button(admin,'使用凭据登录').click(); await enter(admin,room);
    const longName='MoonridgeVisitor';
    for (const name of [longName,'访客']) {const guest=await player(context,origin,server.url,name); await enter(guest,room);}
    await configure(host,'six_player_open');
    await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    await host.getByRole('spinbutton',{name:'平民',exact:true}).fill('1');
    await host.getByRole('spinbutton',{name:'孤独少女',exact:true}).fill('1');
    await host.getByRole('spinbutton',{name:'狼人',exact:true}).fill('1');
    await host.getByRole('spinbutton',{name:'噩梦之影',exact:true}).fill('1');
    await host.getByRole('spinbutton',{name:'猎人',exact:true}).fill('0');
    await host.getByRole('spinbutton',{name:'隐狼',exact:true}).fill('1');
    await button(host,'应用配牌与房规').click(); await host.locator('[data-preset="custom"]').waitFor();
    await button(host,'关闭配置').click();
    assert.equal(await host.locator('.member-more').count(),16);
    assert.ok(await button(pages[0],'配牌与房规').isDisabled());
    assert.ok(await button(admin,'配牌与房规').isEnabled());
    async function inspectMenu(page,kick,enabled) {
        if (!await page.locator('.watchers').isVisible()) await button(page,'观战席').click();
        await button(page,'管理成员 '+longName).click();
        assert.equal(await button(page,kick).isEnabled(),enabled);
        await page.keyboard.press('Escape');
    }
    await inspectMenu(host,'踢出',true);
    await inspectMenu(admin,'踢出',true);
    await inspectMenu(pages[0],'踢出',false);
    await openChat(host,true);
    const chat=host.locator('.conversation');
    for(let i=0;i<15;i++) {
        const message='准备消息 '+i+'　'+('请确认自己的座位。'.repeat(8));
        await chat.getByLabel('发言内容').fill(message); await chat.getByLabel('发言内容').press('Enter');
        await chat.getByText(message,{exact:true}).waitFor();
    }
    await host.bringToFront();
    const log=chat.locator('.chat-history');
    assert.ok(await log.evaluate(el=>el.scrollHeight>el.clientHeight+60),'history must overflow before scrolling');
    await log.hover(); await host.mouse.wheel(0,-4000);
    await host.waitForFunction(()=>document.querySelector('.chat-history').scrollTop<30);

    const reading=await log.evaluate(el=>{el.scrollTop=52; return el.scrollTop;});
    assert.ok(reading>0);
    await host.locator('#tool-handle').hover(); await host.locator('#tool-help').click();
    await host.getByRole('heading',{name:'帮助',exact:true}).waitFor();
    assert.equal(await log.evaluate(el=>el.scrollTop),reading);
    await host.keyboard.press('Escape'); await host.locator('#tool-rail').waitFor({state:'hidden'});
    assert.equal(await log.evaluate(el=>el.scrollTop),reading);

    await button(host,'收起聊天').click();
    await openChat(pages[0]);
    await pages[0].getByLabel('发言内容').fill('留在原位'); await button(pages[0],'发送发言').click();
    await log.getByText('留在原位',{exact:true}).waitFor({state:'attached'});
    await button(host,'收起聊天').waitFor();
    await host.locator('[data-chat-tab="main"] .chat-unread').waitFor();
    assert.equal(await log.evaluate(el=>el.scrollTop),reading);
    const editor=chat.getByLabel('发言内容'), table=host.locator('.live-table');
    const draft='读到这里，稍后继续';
    await editor.fill(draft);
    const historyNode=await log.elementHandle();
    await table.evaluate(el=>el.style.width='899.625px');
    await button(host,'打开聊天').click();
    await host.locator('.chat-column:modal').waitFor();
    assert.equal(await editor.inputValue(),draft);
    await pages[0].getByLabel('发言内容').fill('切换布局期间的新消息');
    await button(pages[0],'发送发言').click();
    await log.getByText('切换布局期间的新消息',{exact:true}).waitFor();
    assert.equal(await log.evaluate(el=>el.scrollTop),reading);
    await table.evaluate(el=>el.style.width='900px');
    await button(host,'展开聊天').waitFor();
    assert.equal(await host.locator('dialog:modal').count(),0);
    await openChat(host);
    assert.ok(await historyNode.evaluate(el=>el===document.querySelector('.chat-history')));
    assert.equal(await editor.inputValue(),draft);
    assert.equal(await log.evaluate(el=>el.scrollTop),reading);
    await host.locator('[data-chat-tab="main"] .chat-unread').waitFor();
    await editor.fill('');
    await table.evaluate(el=>el.style.width='');
    await button(host,'有新消息 ↓').click();
    const directory=new URL('../../build/test-results/',import.meta.url); await mkdir(directory,{recursive:true});
    let valleyLayout;
    async function layouts(page,phase) {
        const valley = page.locator('.phase-panel .valley');
        if (phase==='night' || phase==='day') {
            assert.equal(await valley.evaluate(el=>el.classList.contains('night')),phase==='night');
            const geometry = await valley.locator('[data-plate="valley"]').evaluate(el=>[...el.querySelectorAll('path,use,g')].map(node=>[
                node.tagName,node.getAttribute('d'),node.getAttribute('transform'),node.getAttribute('href')?.split('-').at(-1)
            ]));
            assert.ok(geometry.length>30);
            if (valleyLayout) assert.deepEqual(geometry,valleyLayout,'the same town, trees and wolf must survive the day break');
            valleyLayout=geometry;
        } else await page.locator('.phase-panel .hall').waitFor({state:'attached'});
        assert.equal(await page.locator('.phase-panel').getAttribute('data-scene'),phase);
        if (phase==='night' || phase==='day') assert.match(await page.locator('.phase-panel time').innerText(),/^\d+:\d{2}$/);
        for(const width of [1440,768,320]) {
            await page.setViewportSize({width,height:width===320 ? 720 : 900});
            await page.evaluate(()=>scrollTo(0,0));
            await page.waitForFunction(expected=>!!document.querySelector('.drawer-tools')===expected,width<900);
            assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'horizontal overflow '+phase+' '+width);
            await page.screenshot({animations:'disabled',path:fileURLToPath(new URL('table-'+phase+'-'+width+'.png',directory))});
        }
        await page.setViewportSize({width:1280,height:800});
    }
    await layouts(host,'waiting');
    await seatAndReady(pages,6); await button(host,'开始发牌').click();
    await host.locator('[data-step="fear"]').waitFor();
    const fear=await readGameWindow(host);
    assert.equal(fear.step,'fear');
    const role=await Promise.all(pages.slice(0,6).map(p=>p.locator('[data-hand]').getAttribute('data-hand')));
    const packSeats=[role.indexOf('werewolf'),role.indexOf('nightmare')], hiddenSeat=role.indexOf('hidden_wolf');
    const hidden=pages[hiddenSeat], [writer,reader]=packSeats.map(i=>pages[i]);
    const face=(page,seat)=>page.locator('.seat-wrap').nth(seat).locator('.face');
    for (const seat of packSeats) {
        assert.equal(await face(hidden,seat).innerText(),'已知狼人');
        assert.equal(await pages[seat].locator('.live-board').getByText('互认狼队友',{exact:true}).count(),0);
        assert.equal(await pages[seat].locator('[data-chat-tab="faction"]').count(),0);
    }
    await server.advance(fear);
    await Promise.all([writer,reader,hidden].map(p=>p.locator('[data-step="idol"]').waitFor()));
    for (const [index,seat] of packSeats.entries()) {
        assert.equal(await face(pages[seat],packSeats[1-index]).innerText(),'互认狼队友');
        assert.equal(await face(pages[seat],hiddenSeat).innerText(),'未亮牌');
        await openChat(pages[seat]);
        await pages[seat].locator('[data-chat-tab="faction"]').waitFor();
        await button(pages[seat],'收起聊天').click();
    }
    assert.equal(await hidden.locator('[data-chat-tab="faction"]').count(),0);
    const maiden=pages[role.indexOf('lonely_maiden')], card=maiden.locator('[data-skill="choose_idol"]');
    assert.ok(await card.locator('[data-skip]').isDisabled()); assert.ok(await card.locator('[data-accept]').isDisabled());
    await layouts(maiden,'night');
    await maiden.setViewportSize({width:320,height:720});
    const target=maiden.locator('[data-target-seat]').last();
    const selected=await target.getAttribute('data-target-seat');
    const markedSeat=maiden.locator('.seat-wrap').nth(Number(selected));
    const more=markedSeat.locator('.member-more'), stamp=markedSeat.locator('.seat-mark');
    for (const label of ['平民','神职','狼人','存疑']) {
        await more.click();
        const geometry=()=>maiden.locator('.live-board :is(.seat-wrap,.seat-hit,.seat-body,.member-more)').evaluateAll(els=>
            els.map(el=>el.getBoundingClientRect().toJSON()));
        const before=await geometry();
        await button(markedSeat,'标为'+label).click();
        assert.deepEqual(await geometry(),before,'a private stamp must never move any seat or hit area');
        await markedSeat.getByRole('img',{name:'我的标记：'+label}).waitFor();
        assert.equal(await target.getAttribute('aria-pressed'),'false');
    }
    assert.equal(await markedSeat.locator('.face').innerText(),'未亮牌');
    assert.equal(await host.locator('.seat-mark').count(),0);
    assert.equal(await reader.locator('.seat-mark').count(),0);
    await more.click();
    assert.equal(await button(markedSeat,'标为存疑').getAttribute('aria-pressed'),'true');
    const markMenu=markedSeat.locator('.mark-menu:popover-open');
    const bounds=await markMenu.boundingBox();
    assert.ok(bounds.x>=0 && bounds.x+bounds.width<=320 && bounds.y>=0 && bounds.y+bounds.height<=720);
    await markMenu.screenshot({path:fileURLToPath(new URL('identity-mark-menu.png',directory))});
    await button(markedSeat,'清除标记').click();
    await stamp.waitFor({state:'detached'});
    await markMenu.waitFor({state:'hidden'});
    await more.click();
    await button(markedSeat,'标为狼人').press('Enter');
    await target.click(); assert.ok(await card.locator('[data-accept]').isEnabled());
    await target.click(); assert.ok(await card.locator('[data-accept]').isDisabled());
    await target.focus(); await maiden.keyboard.press('Space');
    await maiden.evaluate(() => {
        const saved = JSON.parse(sessionStorage.getItem('lycan:seat-marks'));
        saved.scope = JSON.stringify(JSON.parse(saved.scope).slice(0,4));
        sessionStorage.setItem('lycan:seat-marks',JSON.stringify(saved));
    });
    await maiden.reload();
    await maiden.locator('[data-target-seat="'+selected+'"][aria-pressed="true"]').waitFor();
    await markedSeat.getByRole('img',{name:'我的标记：狼人'}).waitFor();
    await maiden.locator('#tool-handle').focus();
    await maiden.keyboard.press('Enter');
    await maiden.locator('#tool-guide').click();
    await maiden.getByRole('heading',{name:'图鉴',exact:true}).waitFor();
    await maiden.keyboard.press('Escape');
    await maiden.locator('#tool-rail').waitFor({state:'hidden'});
    await target.click();
    await target.click();
    const roster=await maiden.locator('.members').boundingBox(), footer=await card.boundingBox();
    assert.ok(roster.y+roster.height<=footer.y+1,'action card covers the member list');
    await card.locator('[data-accept]').focus(); await maiden.keyboard.press('Enter');
    await maiden.locator('[data-submit-state="accepted"]').waitFor();
    await inspectMenu(host,'踢出',false);
    assert.ok(await button(admin,'配牌与房规').isDisabled());
    await inspectMenu(admin,'强制踢出',true);
    const knowledge=reader.locator('.personal-sheet + details');
    assert.equal(await host.getByText(/^私有知识/).count(),0);
    assert.equal(await knowledge.evaluate(el=>el.open),false);
    await sampleCourt(reader,'.seat-wrap,.seat-hit,.player-dock,.personal-sheet,.table-fold summary',()=>knowledge.locator('summary').click());
    assert.ok(await knowledge.evaluate(el=>el.open));
    assert.match(await knowledge.locator('summary').innerText(),/已知狼人 1 席/);
    await knowledge.locator('.fold-body').evaluate(el=>Promise.all(el.getAnimations().map(a=>a.finished)));
    const alignment=await knowledge.evaluate(el=>{
        const toggle=el.querySelector('summary').getBoundingClientRect();
        const sheet=el.querySelector('.fold-body').getBoundingClientRect();
        const action=el.closest('.player-dock').querySelector('.turn-slot,.dock-rest').getBoundingClientRect();
        return [toggle.top-sheet.bottom,Math.abs(toggle.bottom-action.bottom)];
    });
    assert.ok(alignment[0]>=0 && alignment[0]<=8 && alignment[1]<=2,'sheet anchored at toggle, both cards aligned: '+alignment);
    assert.equal(await reader.getByText('等待下一次行动').count(),0);
    await openChat(reader,true);
    await button(reader,'房间管理').press('Enter');
    await reader.locator('#room-operations').waitFor();
    await knowledge.locator('.fold-body').press('Escape');
    await reader.locator('#room-operations').waitFor({state:'hidden',timeout:4000});
    assert.ok(await knowledge.evaluate(el=>el.open),'the native popover gets Escape before private records');
    await knowledge.locator('.fold-body').press('Escape');
    assert.ok(await reader.locator('.chat-column').isVisible(),'Escape inside private records leaves a pinned chat open');
    assert.equal(await knowledge.evaluate(el=>el.open),false);
    assert.ok(await knowledge.locator('summary').evaluate(el=>el===document.activeElement));
    await knowledge.locator('summary').press('Enter');
    await knowledge.locator('summary').press('Enter');
    assert.equal(await knowledge.evaluate(el=>el.open),false);
    await knowledge.locator('summary').press('Enter');
    await knowledge.getByText(/^已知狼人/).waitFor();
    assert.equal(await maiden.locator('[data-chat-tab="faction"]').count(),0);
    await reader.setViewportSize({width:320,height:720});
    await button(reader,'我的底牌').click();
    await knowledge.getByText(/^已知狼人/).waitFor();
    await button(reader,'关闭底牌').click();
    await button(reader,'打开聊天').click();
    await reader.locator('[data-chat-tab="main"]').click();
    await button(reader,'关闭聊天').click();
    await button(reader,'我的底牌').click();
    await knowledge.locator('.fold-body').focus();
    await openChat(writer);
    await writer.locator('[data-chat-tab="faction"]').click();
    await writer.getByLabel('发言内容').fill('仅狼队可见');
    await button(writer,'发送发言').click();
    const faction=reader.locator('[data-chat-tab="faction"]');
    await reader.locator('[data-skill="wolf_attack"],.turn-card[data-action="use_skill"]').first().waitFor();
    await reader.waitForFunction(()=>document.querySelector('[data-chat-tab="faction"] .chat-unread')?.textContent==='1');
    assert.ok(await knowledge.evaluate(el=>el.open));
    assert.ok(await knowledge.locator('.fold-body').evaluate(el=>el===document.activeElement),'unread faction chat cannot displace the hand drawer');
    await reader.keyboard.press('Escape');
    assert.equal(await knowledge.evaluate(el=>el.open),false);
    assert.ok(await reader.locator('dialog.personal-column:modal').isVisible());
    await reader.keyboard.press('Escape');
    await reader.locator('dialog.personal-column:modal').waitFor({state:'detached'});
    assert.ok(await button(reader,'我的底牌').evaluate(el=>el===document.activeElement));
    assert.equal(await button(reader,'打开聊天').locator('b').innerText(),'1');
    await button(reader,'打开聊天').click();
    assert.equal(await reader.locator('[data-chat-tab="main"] .chat-unread').count(),0);
    assert.equal(await reader.locator('.chat-history').getByText('仅狼队可见').count(),0);
    await faction.click(); await reader.locator('.chat-history').getByText('仅狼队可见').waitFor();
    await faction.locator('.chat-unread').waitFor({state:'detached'});
    await button(reader,'关闭聊天').click();
    assert.equal(await button(reader,'打开聊天').locator('b').count(),0);
    await reader.setViewportSize({width:1280,height:800});
    assert.equal(await host.locator('[data-chat-tab="faction"]').count(),0);
    const observer=pages[6];
    await openChat(host,true);
    await openChat(observer);
    await observer.locator('[data-chat-tab="spectator"]').click();
    await observer.getByLabel('发言内容').fill('仅观战席能阅读');
    await button(observer,'发送发言').click();
    const spectator=host.locator('[data-chat-tab="spectator"]');
    await spectator.locator('.chat-unread').waitFor();
    assert.equal(await spectator.locator('.chat-unread').innerText(),'1');
    await spectator.click();
    await host.locator('.chat-history').getByText('仅观战席能阅读').waitFor();
    assert.equal(await spectator.locator('.chat-unread').count(),0);
    assert.equal(await maiden.locator('[data-chat-tab="spectator"]').count(),0);
    const line=host.locator('li.chat').filter({hasText:'仅观战席能阅读'});
    assert.equal(await line.locator('.byline span').innerText(),'观战');
    await button(host,'观战席').click();
    const member=button(host,'管理成员 玩家6');
    const uid=(await member.getAttribute('popovertarget')).slice('member-menu-'.length);
    await button(observer,'收起聊天').click();
    await button(observer,'房间管理').click();
    await button(observer,'离开房间').click(); await observer.locator('[data-confirm]').click();
    await member.waitFor({state:'detached'});
    assert.equal(await line.locator('strong').innerText(),'玩家6');
    await host.locator('[data-chat-tab="main"]').click();
    const notices=host.locator('.chat-history .system');
    await notices.filter({hasText:'玩家6 离开了房间'}).waitFor();
    // Hold the private half at a speech handoff and again when the audience changes at settlement.
    const handoff=Promise.withResolvers(), release=Promise.withResolvers();
    let speakingWindow;
    await forwardSocket(host,server.url,server.url,undefined,async m=>{
        if (m.event!=='private_snapshot') return;
        if (speakingWindow && m.window_id!==speakingWindow) await handoff.promise;
        if (m.game_id!==null && m.remaining_ms===null) await release.promise;
    });
    await host.reload();
    await openChat(host,true);
    await notices.filter({hasText:'UID '+uid+' 离开了房间'}).waitFor();
    await host.locator('[data-chat-tab="spectator"]').click();
    assert.equal(await line.locator('strong').innerText(),'UID '+uid);
    await host.getByLabel('发言内容').fill('未发送的观战草稿');
    for(let i=0;i<50;i++){
        const view=await readGameWindow(host);
        if(view.phase==='day_speech') break;
        await server.advance(view);
        await host.waitForFunction(old=>document.querySelector('.live-phase')?.dataset.window!==old,view.window);
    }
    const speaker=await currentSpeaker(host,pages.slice(0,6));
    await markedSeat.getByRole('img',{name:'我的标记：狼人'}).waitFor();
    await layouts(speaker,'day');
    const previousSpeaker=await host.locator('.orator').getAttribute('data-speaker');
    speakingWindow=(await readGameWindow(host)).window;
    await editor.focus();
    await sampleCourt(host,'.wing,.seat-wrap,.seat-wrap .member-more,.astrolabe,.player-dock',async()=>{
        try {
            await button(speaker,'结束发言').click();
            await host.locator('[data-channel="spectator"] .send:disabled').waitFor();
            assert.ok(await editor.evaluate(el=>document.activeElement===el));
        } finally { handoff.resolve(); }
        await host.locator('.orator:not([data-speaker="'+previousSpeaker+'"])').waitFor();
    });
    assert.ok(await editor.evaluate(el=>document.activeElement===el));
    // A restarted server may reuse every numeric ID. Simulate its separate local registration.
    await maiden.evaluate(() => {
        const endpoint = sessionStorage.getItem('lycan:server');
        const slot = JSON.stringify(['lycan:human',endpoint,sessionStorage.getItem('lycan:user:'+endpoint)]);
        const identity = JSON.parse(sessionStorage.getItem(slot));
        sessionStorage.setItem(slot,JSON.stringify({...identity,recordingKey:crypto.randomUUID()}));
    });
    await maiden.reload();
    await maiden.locator('.live-phase[data-phase="day_speech"]').waitFor();
    assert.equal(await stamp.count(),0);
    if (await button(admin,'收起聊天').isVisible()) await button(admin,'收起聊天').click();
    if (!await admin.locator('.watchers').isVisible()) await button(admin,'观战席').click();
    await button(admin,'管理成员 '+longName).click();
    await button(admin,'强制踢出').click(); await admin.locator('[data-confirm]').click();
    await button(host,'管理成员 '+longName).waitFor({state:'detached'});
    await host.locator('[data-chat-tab="main"]').click();
    await notices.filter({hasText:longName+' 已被移出'}).waitFor();
    await spectator.click();
    assert.ok(await button(host,'发送发言').isEnabled());
    try {
        await button(admin,'房间管理').click(); await button(admin,'中止本局').click(); await admin.locator('[data-confirm]').click();
        await host.locator('[data-channel="spectator"] .send:disabled').waitFor();
        assert.equal(await editor.inputValue(),'未发送的观战草稿');
        assert.ok(await button(host,'发送发言').isDisabled());
    } finally { release.resolve(); }
    const result=host.locator('.assembly-tools [data-outcome="administrator_abort"]');
    assert.ok(await result.evaluate(el=>el.open));
    assert.equal(await result.locator('.role-art').count(),0);
    assert.equal(await host.locator('.final-fan').count(),0);
    assert.equal(await host.locator('.live-board :is(.judge-mark,.ballot-links)').count(),0);
    await result.getByText('管理员中止',{exact:true}).waitFor();
    assert.equal(await editor.inputValue(),'');
    assert.ok(await editor.isEnabled());
    assert.equal(await editor.getAttribute('placeholder'),'全房可见');
    assert.equal(await host.locator('.chat-history').getByText('仅观战席能阅读').count(),0);
    await layouts(host,'result');
    await host.setViewportSize({width:320,height:720});
    await result.locator('summary').press('Space');
    assert.equal(await result.evaluate(el=>el.open),false);
});

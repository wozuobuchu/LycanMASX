import assert from 'node:assert/strict';
import test from 'node:test';
import { mirrorRoom } from '../fixtures/mirror-room.mjs';
import { dist, openReleaseBrowser } from '../release-browser.mjs';
import { checkTabFrame } from './frames.mjs';

test('kick confirmation expires when a watcher takes a seat even if still removable',{timeout:20000},async t=>{
    const {origin,context}=await openReleaseBrowser(t,{reducedMotion:'reduce'});
    const page=await context.newPage(), requests=[];
    const kicked=Promise.withResolvers();
    const room=await mirrorRoom(page,origin,{scene:'waiting',watchers:1,empty:1,
        onKick:id=>{requests.push(id);kicked.resolve();}});
    const ask=async id=>{
        await page.locator('[popovertarget="member-menu-'+id+'"].member-more').click();
        await page.locator('#member-menu-'+id).getByRole('button',{name:'踢出'}).click();
        await page.locator('[data-confirm]').waitFor();
    };
    await page.locator('.spectators').click();
    await ask('6');
    room.seatWatcher();
    await page.locator('.seat:not(.watcher) #member-menu-6').waitFor({state:'attached'});
    await page.locator('[data-confirm]').click();
    await ask('2');
    await page.locator('[data-confirm]').click();
    await kicked.promise;
    assert.deepEqual(requests,['2']);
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

test('a long host name preserves the phone heading and action hit area',async t=>{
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
    const originalButton=await page.locator('[data-accept]').boundingBox();
    room.hostLeaves();
    await heading.getByText('房主 '+playerName).waitFor();
    await layout();
    assert.deepEqual(await heading.boundingBox(),before);
    assert.deepEqual(await page.locator('[data-accept]').boundingBox(),originalButton);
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

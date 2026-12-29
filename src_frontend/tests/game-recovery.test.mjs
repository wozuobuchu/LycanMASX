import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { gameServer, readGameWindow } from './game-server.mjs';
import { openReleaseBrowser } from './release-browser.mjs';
import { openChat, button, configure, createTable, currentSpeaker, enter, forwardSocket, player, sampleCourt, seatAndReady, toggleCardLock } from './room-browser.mjs';

async function advanceTo(host, server, match) {
    await host.locator('.live-phase').waitFor();
    for (let n=0;n<90;++n) {
        const current=await readGameWindow(host);
        if (Object.entries(match).every(([k,v])=>current[k]===v)) return current;
        await server.advance(current);
        await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,current.window,{polling:30});
    }
    throw new Error('Never reached '+JSON.stringify(match));
}

async function receiptFault(page,url,action,disconnect = true) {
    const fault={count:0,drop:true,request:null};
    await forwardSocket(page,url,url,m=>{
        if ((m.data?.action ?? m.op)===action) {fault.count++; fault.request=m.request_id;}
    },(m,route,upstream)=>{
        if (fault.drop && fault.request && m.request_id===fault.request && m.ok===true) {
            fault.drop=false;
            if (disconnect) { route.close(); upstream.close(); }
            return false;
        }
    });
    await page.reload();
    return fault;
}

test('lost create receipt is reconciled without a second room', {timeout:60000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const page=await player(context,origin,server.url,'建房核对');
    const fault=await receiptFault(page,server.url,'create_room',false);
    await button(page,'创建房间').click();
    assert.equal(await button(page,'创建房间').getAttribute('aria-busy'),'true');
    await page.locator('#tool-handle').click();
    await page.locator('#tool-guide').click();
    await page.getByRole('heading',{name:'图鉴',exact:true}).waitFor();
    await page.getByRole('button',{name:'关闭侧栏'}).click();
    await page.locator('.live-table').waitFor({timeout:15000});
    await page.getByText('已核对，房间操作已生效').waitFor();
    assert.equal(fault.count,1);
    let firstId, repeatId, release, releaseRepeat;
    const held=new Promise(resolve=>{release=resolve;});
    const repeating=new Promise(resolve=>{releaseRepeat=resolve;});
    await forwardSocket(page,server.url,server.url,m=>{
        if(m.data?.text==='连续第一条') firstId=m.request_id;
        if(m.data?.text==='重新输入') repeatId=m.request_id;
    },async m=>{
        if(firstId && m.request_id===firstId) await held;
        if(repeatId && m.request_id===repeatId) await repeating;
    });
    await page.reload();
    await openChat(page);
    const channel=page.locator('[data-channel="spectator"]');
    const input=channel.getByLabel('发言内容'), send=button(channel,'发送发言');
    try {
        await input.fill('连续第一条'); await send.click();
        await send.and(page.locator('[aria-busy="true"]')).waitFor();
        await input.fill('连续第二条'); await send.click();
    } finally { release(); }
    await channel.locator('li').filter({hasText:'连续第二条'}).waitFor();
    assert.equal(await channel.locator('li').filter({hasText:'连续第一条'}).count(),1);
    await page.waitForFunction(()=>document.querySelector('[data-channel="spectator"] textarea')?.value==='');
    try {
        await input.fill('重新输入'); await send.click();
        await send.and(page.locator('[aria-busy="true"]')).waitFor();
        await input.fill(''); await input.fill('重新输入');
    } finally { releaseRepeat(); }
    await send.and(page.locator('[aria-busy="false"]')).waitFor();
    assert.equal(await input.inputValue(),'重新输入');
    const chat=await receiptFault(page,server.url,'spectator_chat',false);
    await openChat(page);
    await channel.getByLabel('发言内容').fill('房内只发一次');
    await button(channel,'发送发言').click();
    await button(page,'重新核对').waitFor();
    await openChat(page);
    await button(channel,'发送发言').click();
    await page.reload();
    await button(page,'重新核对').click();
    await button(page,'结束核对').click(); await page.locator('[data-confirm]').click();
    await page.getByText('已结束核对',{exact:false}).waitFor();
    assert.equal(chat.count,1);
});

test('identical deck reapplication is reconciled against the sender after a disconnect', {timeout:90000}, async t => {
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const host = await player(context,origin,server.url,'配牌房主');
    await button(host,'创建房间').click();
    await configure(host,'six_player_open');
    const room = await host.locator('.live-table').getAttribute('data-room');
    const admin = await player(context,origin,server.url,'锁牌员',{admin:true});
    await enter(admin,room);
    await button(admin,'配牌').click();
    const card = button(admin,'预言家 第1张');
    const lock = card.getByRole('img',{name:'已锁定'});

    let fault, receipt, writes = 0;
    await forwardSocket(host,server.url,server.url,async (m,route,upstream) => {
        if (m.data?.action !== 'set_template') return;
        ++writes;
        if (fault === 'receipt') { receipt = m.request_id; return; }
        if (fault === 'peer') {
            // Another member's identical apply clears the lock but cannot confirm the host's write.
            await button(admin,'关闭配牌').click();
            await button(admin,'配牌与房规').click();
            await button(admin,'应用配牌与房规').click();
            await button(admin,'关闭配置').click();
            await button(admin,'配牌').click();
            await card.waitFor();
            await lock.waitFor({state:'detached'});
        }
        route.close();
        upstream.close();
        return false;
    }, (m,route,upstream) => {
        if (receipt !== undefined && m.request_id === receipt && m.ok === true) {
            receipt = undefined;
            route.close();
            upstream.close();
            return false;
        }
    });
    await host.reload();
    for (const boundary of ['request','receipt','peer']) {
        fault = boundary;
        if (!await lock.count()) await toggleCardLock(admin,'预言家');
        await lock.waitFor();
        const previousWrites = writes;
        await button(host,'配牌与房规').click();
        await button(host,'应用配牌与房规').click();
        const message = boundary === 'receipt' ? '已核对，房间操作已生效' : '房间操作结果未确认，请查看当前房间后重新选择';
        await host.getByText(message,{exact:true}).waitFor();
        await host.locator('.live-table[data-room="' + room + '"][data-preset="six_player_open"]').waitFor();
        await lock.waitFor({state:boundary === 'request' ? 'visible' : 'detached'});
        assert.equal(writes,previousWrites + 1,'the host must send the apply only once');
    }
});

test('lost speech and ballot receipts recover once from the actual game', {timeout:180000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const chatWrites=new Map();
    context.on('page',page=>page.on('websocket',socket=>socket.on('framesent',({payload})=>{
        const data=JSON.parse(payload).data;
        if (['game_chat','spectator_chat'].includes(data?.action)) chatWrites.set(page,(chatWrites.get(page) ?? 0)+1);
    })));
    const {host,pages}=await createTable(context,origin,server.url,{avatar:'熊'},{admin:true});
    await configure(host,'six_player_open'); await seatAndReady(pages,6);
    await button(host,'开始发牌').click(); await host.locator('.live-phase').waitFor();
    const seats=pages.slice(0,6);
    const roles=await Promise.all(seats.map(p=>p.locator('[data-hand]').getAttribute('data-hand')));
    const seer=seats[roles.indexOf('seer')];
    const inspect=seer.locator('.turn-card[data-skill="inspect_alignment"]');
    for (let n=0; n<30; n++) {
        const view=await readGameWindow(seer);
        if(await inspect.count())break;
        await server.advance(view);
        await seer.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,view.window);
    }
    await button(seer,'查验阵营').click();
    await inspect.waitFor();
    await seer.locator('[data-target-seat]').first().focus();
    await seer.keyboard.press('Space');
    await inspect.locator('[data-accept]').focus(); await seer.keyboard.press('Enter');
    await seer.locator('[data-submit-state="accepted"]').waitFor();
    await advanceTo(host,server,{phase:'day_speech'});
    const speaker=await currentSpeaker(host,seats);
    await speaker.setViewportSize({width:320,height:680});
    assert.ok(await speaker.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const speech=await receiptFault(speaker,server.url,'game_chat');
    await button(speaker,'前往发言').click();
    const channel=speaker.locator('[data-channel="game"]');
    assert.equal(await channel.getByLabel('发言内容').getAttribute('placeholder'),'公开发言');
    await openChat(host);
    const readonly=host.getByLabel('发言内容');
    assert.equal(await readonly.getAttribute('placeholder'),'公开发言　当前不可发言');
    assert.ok(await readonly.isDisabled());
    assert.ok(await button(host,'发送发言').isDisabled());
    await readonly.dispatchEvent('keydown',{key:'Enter'});
    await host.locator('.composer').evaluate(form=>form.requestSubmit());
    await channel.getByLabel('发言内容').fill('本窗发言，只发送一次');
    await button(channel,'发送发言').click();
    try {
        await speaker.locator('[data-submit-state="accepted"]').waitFor({timeout:20000});
    } catch (error) {
        // Distinguish a missed click from a missing echo or a stale receipt without logging message bodies.
        const state=await speaker.evaluate(()=>({
            connected:!!document.querySelector('.live-table'),
            drawer:!!document.querySelector('.chat-column[open]'),
            hasDraft:!!document.querySelector('.composer textarea')?.value,
            receipt:document.querySelector('[data-submit-state]')?.dataset.submitState,
            sent:document.querySelectorAll('.chat-history li.mine').length,
        }));
        console.error('Speech recovery', {writes:speech.count,dropped:!speech.drop,...state});
        throw error;
    }
    if (!await channel.isVisible()) await button(speaker,'打开聊天').click();
    assert.equal(await channel.getByLabel('发言内容').inputValue(),'','the restored receipt clears the original draft');
    await channel.getByText('本窗发言，只发送一次',{exact:false}).first().waitFor();
    assert.equal(await channel.locator('li').filter({hasText:'只发送一次'}).count(),1);
    const recovered=channel.locator('li.mine').filter({hasText:'只发送一次'});
    const seat=seats.indexOf(speaker);
    assert.equal(await recovered.locator('.byline strong').innerText(),'玩家'+seat);
    assert.equal(await recovered.locator('.byline span').innerText(),seat+' 号席');
    assert.equal(await recovered.locator('use').getAttribute('href'),await speaker.getByRole('article',{name:seat+' 号席 玩家'+seat,exact:true}).locator('.animal use').getAttribute('href'));
    assert.match(await recovered.locator('use').getAttribute('href'), /#bear$/);
    assert.equal(speech.drop,false,'the successful speech receipt must actually have been withheld');
    assert.equal(speech.count,1);
    assert.equal(chatWrites.get(host) ?? 0,0);
    await openChat(host);
    await host.locator('[data-chat-tab="spectator"]').click();
    await host.getByLabel('发言内容').fill('观战席可以发言');
    await button(host,'发送发言').click();
    await host.locator('.chat-history').getByText('观战席可以发言',{exact:true}).waitFor();
    assert.equal(chatWrites.get(host),1);
    // This connection keeps its original UI session across automatic recovery.
    const observer=pages[6];
    let transport, pause=false, release;
    const resume=new Promise(resolve=>{release=resolve;});
    await forwardSocket(observer,server.url,server.url,async m=>{
        if (pause && m.op==='reconnect') await resume;
    },(_m,_route,upstream)=>{transport=upstream;});
    await observer.reload();
    const spectatorTab=observer.locator('[data-chat-tab="spectator"]');
    await openChat(observer);
    await spectatorTab.click();
    await observer.locator('.chat-history').getByText('观战席可以发言',{exact:true}).waitFor();
    await observer.getByLabel('发言内容').fill('等下一位发完再说');
    pause=true; transport.close();
    try {
        await observer.locator('.live-table').waitFor({state:'detached'});
        await host.getByLabel('发言内容').fill('离线期间的消息');
        await button(host,'发送发言').click();
        await host.locator('.chat-history').getByText('离线期间的消息',{exact:true}).waitFor();
    } finally { release(); }
    await openChat(observer);
    await spectatorTab.locator('.chat-unread').waitFor();
    assert.equal(await spectatorTab.locator('.chat-unread').innerText(),'1','only the message sent during recovery is unread');
    await spectatorTab.click();
    const missed=observer.locator('.chat-history').getByText('离线期间的消息',{exact:true});
    await missed.waitFor();
    assert.equal(await missed.count(),1);
    assert.equal(await observer.getByLabel('发言内容').inputValue(),'等下一位发完再说');
    const speechWindow=await readGameWindow(host);
    const endSpeech=await receiptFault(speaker,server.url,'end_speech');
    await button(speaker,'结束发言').click();
    await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,speechWindow.window);
    assert.equal(await server.advance(speechWindow),false,'a delayed clock step must not end the next speech');
    await speaker.locator('[data-submit-state="speech_ended"]').waitFor({timeout:20000});
    assert.equal(endSpeech.count,1);
    await advanceTo(host,server,{phase:'exile_vote'});
    const voter=seats[0], ballot=await receiptFault(voter,server.url,'vote');
    const form=voter.locator('[data-action="vote"]');
    await button(form,'弃权').click();
    await voter.locator('[data-submit-state="accepted"]').waitFor({timeout:20000});
    assert.equal(ballot.count,1);
    if(await button(host,'收起聊天').isVisible()) await button(host,'收起聊天').click();
    await button(host,'房间管理').click();
    await button(host,'关闭房间').click(); await host.locator('[data-confirm]').click();
    const closure=voter.locator('details').filter({has:voter.locator('summary').filter({hasText:'对局已因关房结束'})});
    await closure.locator('summary').click();
    assert.equal(await closure.getByRole('list',{name:'参赛名单'}).getByRole('listitem').count(),6);
});

test('sheriff choices, withdrawal and votes stay in place through a runoff', {timeout:120000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await player(context,origin,server.url,'竞选房主');
    await button(host,'创建房间').click();
    const room=await host.locator('.live-table').getAttribute('data-room');
    await configure(host,'six_player_open',false,true);
    const guests=await Promise.all(Array.from({length:5},(_,i)=>player(context,origin,server.url,'竞选席'+i)));
    await Promise.all(guests.map(p=>enter(p,room)));
    await seatAndReady([host,...guests],6);
    await button(host,'开始发牌').click();
    await advanceTo(host,server,{phase:'sheriff_signup'});
    const card=host.locator('.turn-card[data-action="sheriff_candidacy"]');
    const layout='.turn-slot,.player-dock,.personal-sheet,.seat-wrap,.phase-copy';
    const submitted=host.locator('.submitted');
    await card.waitFor();
    await sampleCourt(host,layout+',.turn-controls button',async()=>{
        await button(card,'不上警').click();
        await card.locator('[data-skip][aria-pressed=true]').waitFor();
    });
    await submitted.locator('summary').click();
    await submitted.getByText('未参选',{exact:true}).waitFor();
    await submitted.locator('summary').click();
    // Keep a confirmed answer while a change waits for its reply, then reject just that attempt.
    const {promise:rejection,resolve:intercept}=Promise.withResolvers();
    let captured=false;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if (captured || m.data?.action!=='sheriff_candidacy') return;
        captured=true;
        intercept(()=>route.send(JSON.stringify({op:m.op,request_id:m.request_id,ok:false,error:'forbidden'})));
        return false;
    });
    await host.setViewportSize({width:844,height:390});
    await host.reload();
    await card.locator('[data-skip][aria-pressed=true]').waitFor();
    // The saved choice can render before ResizeObserver switches the reloaded table to its compact layout.
    await button(host,'我的底牌').waitFor();
    await sampleCourt(host,layout+',.turn-controls button',async()=>{
        await button(card,'上警').click();
        const receipt=card.locator('.turn-receipt');
        await card.locator('[data-submit-state=sending]').waitFor();
        assert.equal(await button(card,'不上警').getAttribute('aria-pressed'),'true');
        assert.ok(await button(card,'上警').isDisabled());
        await submitted.locator('summary').click();
        await submitted.getByText('未参选',{exact:true}).waitFor();
        const rejectChange=await rejection;
        rejectChange();
        await card.locator('[data-submit-state=failed]').waitFor();
        assert.ok(await receipt.evaluate(el=>{
            const body=el.closest('.turn-slot').getBoundingClientRect(), box=el.getBoundingClientRect();
            return box.y>=body.y && box.bottom<=body.bottom;
        }));
        assert.equal(await button(card,'不上警').getAttribute('aria-pressed'),'true');
        await button(card,'上警').click();
        await card.locator('[data-accept][aria-pressed=true]').waitFor();
    });
    await host.reload();
    await card.locator('[data-accept][aria-pressed=true]').waitFor();
    assert.ok(await button(card,'不上警').isEnabled());
    await host.setViewportSize({width:320,height:720});
    const title=await card.locator('.turn-title').boundingBox(), record=await submitted.locator('summary').boundingBox();
    assert.ok(title.x+title.width<=record.x);
    await submitted.locator('summary').click();
    await submitted.getByText('已参选',{exact:true}).waitFor();
    await submitted.locator('summary').click();
    await host.setViewportSize({width:1280,height:800});
    await Promise.all(guests.map((p,i)=>button(p.locator('.turn-card'),i<2?'上警':'不上警').click()));
    await host.locator('[data-phase=sheriff_speech]').waitFor();
    const speaker=Number(await host.locator('.orator').getAttribute('data-speaker'));
    const seats=[host,...guests], withdraw=speaker===0 ? 1 : 0, candidate=seats[withdraw];
    await button(candidate.locator('.personal-sheet'),'退水').click();
    await sampleCourt(candidate,layout,async()=>{
        await button(candidate.locator('.turn-card'),'退水').click();
        await candidate.locator('.turn-result').getByText('已退水',{exact:true}).waitFor();
    });
    await advanceTo(host,server,{phase:'sheriff_vote'});
    const voters=seats.slice(3), targets=[0,1,2].filter(i=>i!==withdraw);
    const first=voters[0];
    await first.setViewportSize({width:320,height:720});
    await first.locator('[data-target-seat="'+targets[0]+'"]').click();
    await sampleCourt(first,layout,async()=>{
        await button(first,'确认投票').click();
        await first.locator('.turn-result').getByText('已投给 '+targets[0]+' 号',{exact:true}).waitFor();
    });
    await voters[1].locator('[data-target-seat="'+targets[1]+'"]').click();
    await button(voters[1],'确认投票').click();
    await button(voters[2],'弃权').click();
    await host.locator('[data-phase=tie_speech]').waitFor();
    const finalist=seats[targets[0]];
    await button(finalist.locator('.personal-sheet'),'退水').click();
    await button(finalist.locator('.turn-card'),'退水').click();
    await finalist.locator('[data-phase=tie_speech]').waitFor({state:'detached'});
    assert.equal(await finalist.locator('.turn-result').count(),0);
    const exileWindow=await advanceTo(host,server,{phase:'exile_vote'});
    await openChat(host);
    const ballots=host.locator('.chat-history details');
    assert.equal(await ballots.filter({hasText:'警长投票 公开票型'}).evaluate(el=>el.open),false);
    await server.advance(exileWindow);
    const exile=ballots.filter({hasText:'放逐投票 公开票型'}).first();
    // A fresh decision can close the chat. The public ballot itself must still start expanded.
    await exile.waitFor({state:'attached'});
    // A ballot event may arrive before the paired snapshots for the following window.
    await host.waitForFunction(id=>{
        const phase=document.querySelector('.live-phase');
        return phase && phase.dataset.window!==id;
    },exileWindow.window);
    const afterVote=await readGameWindow(host);
    assert.equal(await exile.evaluate(el=>el.open),true);
    await openChat(host);
    await exile.locator('p').first().waitFor();
    await exile.locator('summary').click();
    const count=await host.locator('.chat-history li').count();
    await server.advance(afterVote);
    await host.waitForFunction(n=>document.querySelectorAll('.chat-history li').length>n,count);
    assert.equal(await exile.evaluate(el=>el.open),false);
});

test('selecting a duel again keeps its target through reload and the hand drawer', {timeout:120000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await player(context,origin,server.url,'房主');
    await button(host,'创建房间').click();
    const room=await host.locator('.live-table').getAttribute('data-room');
    await configure(host,'six_player_open');
    await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    await host.getByRole('spinbutton',{name:'猎人',exact:true}).fill('0');
    await host.getByRole('spinbutton',{name:'骑士',exact:true}).fill('1');
    await button(host,'应用配牌与房规').click(); await host.locator('[data-preset="custom"]').waitFor();
    await button(host,'关闭配置').click();
    async function checkHighlight(seat) {
        const card=seat.locator('xpath=ancestor::article');
        await seat.page().mouse.move(0,0);
        // The hover highlight is painted on the glass surface beneath the transparent hit target.
        const surface=()=>card.evaluate(el=>getComputedStyle(el,'::after').backgroundImage);
        const original=await surface();
        assert.notEqual(original,'none');
        await seat.hover();
        assert.equal(await seat.evaluate(el=>getComputedStyle(el).backgroundColor),'rgba(0, 0, 0, 0)');
        assert.notEqual(await surface(),original);
        await seat.page().mouse.move(0,0);
        assert.equal(await surface(),original);
    }
    const directory=new URL('../build/test-results/',import.meta.url);
    await mkdir(directory,{recursive:true});
    await checkHighlight(host.locator('[data-sit="0"]'));
    const guests=await Promise.all(Array.from({length:5},(_,i)=>player(context,origin,server.url,'同桌'+i)));
    await Promise.all(guests.map(p=>enter(p,room)));
    const seats=[host,...guests];
    await seatAndReady(seats,6); await button(host,'开始发牌').click();
    const roles=await Promise.all(seats.map(p=>p.locator('[data-hand]').getAttribute('data-hand')));
    const knight=seats[roles.indexOf('knight')];
    await advanceTo(knight,server,{phase:'day_speech'});
    for (let n=0;n<seats.length;n++) {
        const view=await readGameWindow(knight);
        if(await knight.locator('.turn-card[data-action="end_speech"]').count())break;
        await server.advance(view);
        await knight.waitForFunction(old=>document.querySelector('.live-phase')?.dataset.window!==old,view.window);
    }
    const tabs=knight.getByRole('tablist',{name:'切换待办'}), duel=tabs.getByRole('tab',{name:'决斗',exact:true});
    const speech=tabs.getByRole('tab',{name:'公开发言',exact:true}), ability=knight.locator('[data-ability="duel"]');
    assert.equal(await speech.getAttribute('aria-selected'),'true');
    await ability.click();
    const target=knight.locator('[data-target-seat]').last(), number=await target.getAttribute('data-target-seat');
    await checkHighlight(target);
    await knight.locator('.turn-card').screenshot({path:fileURLToPath(new URL('turn-tabs-desktop.png',directory)),animations:'disabled'});
    await target.click();
    const picked=knight.locator('[data-target-seat="'+number+'"][aria-pressed="true"]');
    await picked.waitFor();
    const member=picked.locator('xpath=ancestor::article').getByRole('button',{name:/管理成员/});
    await member.click(); await knight.keyboard.press('Escape');
    await picked.waitFor();
    await duel.focus(); await knight.keyboard.press('ArrowLeft');
    assert.equal(await speech.getAttribute('aria-selected'),'true');
    await knight.keyboard.press('ArrowRight'); await picked.waitFor();

    await ability.click();
    await picked.waitFor();
    assert.equal(await ability.getAttribute('aria-pressed'),'true');
    await knight.reload(); await picked.waitFor();
    await knight.setViewportSize({width:320,height:720});
    await knight.locator('.turn-card').screenshot({path:fileURLToPath(new URL('turn-duel-320.png',directory)),animations:'disabled'});
    await duel.focus(); await knight.keyboard.press('Enter');
    await picked.waitFor(); assert.ok(await duel.evaluate(el=>el===document.activeElement));
    assert.ok(await knight.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));

    await button(knight,'我的底牌').click(); await ability.click(); await picked.waitFor();
    assert.equal(await duel.getAttribute('aria-selected'),'true');
    await advanceTo(knight,server,{phase:'exile_vote'});
    await knight.locator('.turn-card[data-action="vote"]').waitFor();
    assert.equal(await picked.count(),0);
});

test('same-name skill tabs preserve independent drafts and reconcile withdrawals at 320px', {timeout:240000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t,{hasTouch:true});
    const {host,pages,room}=await createTable(context,origin,server.url);
    await configure(host,'six_player_open'); await seatAndReady(pages,6);
    await button(host,'开始发牌').click();
    const page=pages[0], observer=pages[6];
    await page.locator('.live-phase').waitFor();
    await advanceTo(page,server,{phase:'day_speech'});
    const window=await page.locator('.live-phase').getAttribute('data-window');

    // Project deterministic skill instances into this player's real private snapshots only.
    const copies=['role','granted','copied'].map((origin,index)=>({
        action:'use_skill',skill:'cooperative_poison',skill_instance_id:String(101+index),source:{origin},
        candidates:[1,2],min_targets:1,max_targets:1,helpers:[3,4],helper_count:1,
    }));
    const pass={action:'pass'}, vote={action:'vote',candidates:[1,2,null]};
    let available=[...copies,pass], submitted=[];
    await forwardSocket(page,server.url,server.url,(message,route)=>{
        if (message.data?.action!=='use_skill') return;
        route.send(JSON.stringify({op:message.op,request_id:message.request_id,ok:false,error:'forbidden'}));
        return false;
    },(message,route)=>{
        if (message.event!=='private_snapshot' || message.window_id!==window) return;
        message.current_game.skills=copies;
        message.current_game.submitted=submitted;
        message.actions=available;
        route.send(JSON.stringify(message));
        return false;
    });
    await page.setViewportSize({width:320,height:800});
    await page.reload();
    const tabs=page.getByRole('tablist',{name:'切换待办'}), tab=name=>tabs.getByRole('tab',{name,exact:true});
    const labels=['协作毒药 原生 101','协作毒药 受赠 102','协作毒药 模仿 103'];
    const [first,second,third]=labels.map(tab);
    await first.waitFor();
    assert.deepEqual(await tabs.getByRole('tab').allTextContents(),labels);
    assert.ok(await tabs.evaluate(el=>el.scrollWidth>el.clientWidth));
    assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    const selected=()=>tabs.getByRole('tab',{selected:true}).innerText();
    const seat=n=>page.locator('[data-target-seat="'+n+'"]');
    async function choose(target,helper) {
        await button(page,'选目标').tap(); await seat(target).tap();
        await button(page,'选协助者').tap(); await seat(helper).tap();
        assert.ok(await button(page,'确认使用').isEnabled());
    }
    async function checkDraft(target,helper) {
        await button(page,'选目标').tap(); assert.equal(await seat(target).getAttribute('aria-pressed'),'true');
        await button(page,'选协助者').tap(); assert.equal(await seat(helper).getAttribute('aria-pressed'),'true');
    }
    await choose(1,3);
    await second.tap(); assert.equal(await selected(),labels[1]);
    assert.ok(await button(page,'确认使用').isDisabled());
    await choose(2,4);
    await second.focus(); await page.keyboard.press('End');
    assert.equal(await selected(),labels[2]);
    assert.ok(await third.evaluate(el=>el===document.activeElement));
    await page.waitForFunction(()=>{
        const strip=document.querySelector('.turn-tabs'), last=strip.lastElementChild.getBoundingClientRect();
        return strip.scrollLeft>0 && last.right<=strip.getBoundingClientRect().right+1;
    });
    await page.keyboard.press('Home'); assert.equal(await selected(),labels[0]);
    await checkDraft(1,3);
    await third.tap(); assert.equal(await selected(),labels[2]);
    await second.tap(); await checkDraft(2,4);
    await button(page,'我的底牌').tap();
    await page.locator('[data-ability="cooperative_poison"][title$="实例 102"]').tap();
    await checkDraft(2,4);
    await page.reload();
    await second.waitFor();
    assert.equal(await selected(),labels[1]);
    await checkDraft(2,4);

    // A spectator membership change publishes a new paired snapshot in the same window.
    async function leaveAsObserver() {
        await button(observer,'房间管理').click();
        await button(observer,'离开房间').click(); await observer.locator('[data-confirm]').click();
        await observer.getByRole('heading',{name:'游戏大厅'}).waitFor();
    }
    available=[copies[0],copies[2],pass];
    submitted=[{...copies[1],targets:[2],helpers:[4]}];
    await leaveAsObserver();
    await first.waitFor();
    assert.equal(await selected(),labels[0]);
    await checkDraft(1,3);

    // Even on a short phone the choice row must fit and a rejection must come into view.
    await page.setViewportSize({width:568,height:320});
    const description=page.locator('.turn-description');
    assert.ok(await description.evaluate(el=>{
        const row=el.querySelector('.chips').getBoundingClientRect(), box=el.getBoundingClientRect();
        return row.y>=box.y && row.bottom<=box.bottom+1;
    }));
    await description.evaluate(el=>el.scrollTop=el.scrollHeight);
    assert.ok(await description.evaluate(el=>el.scrollTop>0));
    await button(page,'确认使用').tap();
    const failed=description.locator('[data-submit-state=failed]');
    await failed.waitFor();
    assert.ok(await failed.evaluate(el=>el.parentElement.scrollTop===0));
    await page.setViewportSize({width:320,height:800});

    // The review occupies the card, so a seat tap must reveal the draft it just changed.
    const record=page.locator('.submitted summary');
    await record.tap();
    await page.locator('.submitted[open]').waitFor();
    await seat(4).tap();
    await first.waitFor();
    await checkDraft(1,4);
    await record.tap();
    await page.locator('.submitted[open]').waitFor();
    available=[vote,pass];
    await enter(observer,room);
    const passTab=tab('放弃本窗剩余行动');
    await passTab.tap();
    await record.tap();
    await page.locator('.submitted[open]').waitFor();
    const previous=submitted;
    submitted=[];
    available=[vote,pass,copies[0]];
    await leaveAsObserver();
    await record.waitFor({state:'detached'});
    await passTab.waitFor({state:'detached'});
    assert.equal(await selected(),'投票');
    submitted=previous;
    available=[vote,pass];
    await enter(observer,room);
    await record.waitFor();
    await passTab.waitFor();
    assert.equal(await selected(),'投票');
    assert.equal(await page.locator('.live-phase').getAttribute('data-window'),window);
});

test('two real invitations stay separate when a target leaves while a helper is offline', {timeout:180000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const {host,pages}=await createTable(context,origin,server.url);
    const summary=button(host,'配牌与房规');
    await summary.click(); await host.getByText('编辑角色张数',{exact:true}).click();
    const counts={狼人:3,平民:6,预言家:1,女巫:0,猎人:0,愚者:0,觉醒女巫:2};
    for (const [name,count] of Object.entries(counts)) await host.getByRole('spinbutton',{name,exact:true}).fill(String(count));
    await host.getByLabel('公开票型').uncheck();
    await button(host,'应用配牌与房规').click(); await host.locator('[data-preset="custom"]').waitFor(); await button(host,'关闭配置').click();
    await seatAndReady(pages,12); await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor(); await advanceTo(host,server,{step:'witch'});
    const roles=await Promise.all(pages.map(p=>p.locator('[data-hand]').getAttribute('data-hand')));
    const witches=roles.flatMap((r,i)=>r==='awakened_witch' ? [i] : []);
    const villagers=roles.flatMap((r,i)=>r==='villager' ? [i] : []);
    const helper=pages[villagers[0]];
    const delayed=Promise.withResolvers();
    let sentChat;
    await forwardSocket(helper,server.url,server.url,m=>{
        if(m.data?.text==='只在本邀请讨论')sentChat=m.request_id;
    },(m,route)=>{
        if(sentChat && m.request_id===sentChat && m.ok){
            delayed.resolve(()=>route.send(JSON.stringify(m)));
            return false;
        }
    });
    await helper.reload();
    await helper.locator('.live-phase').waitFor();
    async function propose(witch,target,helpers) {
        const form=pages[witch].locator('[data-skill="cooperative_poison"]');
        const ability=pages[witch].locator('[data-ability="cooperative_poison"]:enabled');
        if (await ability.getAttribute('aria-pressed')!=='true') await ability.click();
        await pages[witch].locator('[data-target-seat="'+target+'"]').click();
        await button(form,'选协助者').click();
        for (const h of helpers) await pages[witch].locator('[data-target-seat="'+h+'"]').click();
        await form.locator('[data-accept]').click();
        await pages[witch].locator('[data-submit-state="accepted"]').waitFor();
    }
    // First-night agreements unlock the real two-helper discussions on the following night.
    await propose(witches[0],villagers[5],[villagers[1]]);
    await propose(witches[1],villagers[5],[villagers[2]]);
    await advanceTo(host,server,{phase:'collaboration'});
    for(const i of [1,2]) {
        const f=pages[villagers[i]].locator('[data-action="decision"]');
        await button(f,'确认答复').click();
        await pages[villagers[i]].locator('[data-submit-state="accepted"]').waitFor();
    }
    await advanceTo(host,server,{step:'witch'});
    const fallen=pages[villagers[5]];
    await openChat(fallen);
    await fallen.locator('[data-chat-tab="spectator"]').click();
    await fallen.getByLabel('发言内容').fill('我已出局');
    await button(fallen,'发送发言').click();
    // A live spectator message opens its channel without a competing click on the disappearing tab.
    await host.locator('[data-chat-tab="spectator"][aria-pressed="true"]').waitFor();
    const deadLine=host.locator('li.chat').filter({hasText:'我已出局'});
    assert.equal(await deadLine.locator('.byline span').innerText(),villagers[5]+' 号席');
    assert.equal(await deadLine.locator('strong').innerText(),'玩家'+villagers[5]);
    await propose(witches[0],villagers[1],[villagers[0],villagers[3]]);
    await propose(witches[1],villagers[2],[villagers[0],villagers[4]]);
    await advanceTo(host,server,{phase:'collaboration'});
    const tabs=helper.getByRole('tablist',{name:'切换待办'});
    const invitation=tabs.getByRole('tab').filter({hasText:'目标 '+villagers[1]+' 号'});
    await invitation.waitFor();
    assert.equal(await tabs.getByRole('tab').count(),2);
    await invitation.click();
    const activeCard=helper.locator('.turn-card');
    const doomed=await activeCard.getAttribute('data-decision');
    await tabs.getByRole('tab',{selected:false}).click();
    const surviving=await activeCard.getAttribute('data-decision');
    assert.notEqual(surviving,doomed);
    await invitation.click();
    assert.equal(await activeCard.getAttribute('data-decision'),doomed);
    await helper.setViewportSize({width:320,height:720});
    await button(helper,'打开聊天').click();
    const firstTab=helper.locator('[data-chat-tab="invite/'+doomed+'"]');
    const secondTab=helper.locator('[data-chat-tab^="invite/"]').and(helper.locator(':not([data-chat-tab="invite/'+doomed+'"])'));
    await secondTab.click();
    await helper.getByLabel('发言内容').fill('另一份邀请的草稿');
    await firstTab.click();
    assert.equal(await helper.getByLabel('发言内容').inputValue(),'');
    assert.equal(await helper.getByLabel('发言内容').getAttribute('placeholder'),'仅本组协助者可见');
    const strip=await helper.locator('.chat-tabs').boundingBox(), close=await button(helper,'关闭聊天').boundingBox();
    const composer=await helper.getByLabel('发言内容').boundingBox();
    assert.ok(composer.y>=close.y+close.height);
    assert.ok(strip.y>=composer.y+composer.height);
    const firstPeer=pages[villagers[3]], peerTab=firstPeer.locator('[data-chat-tab="invite/'+doomed+'"]');
    await openChat(firstPeer);
    await firstPeer.locator('[data-chat-tab="main"]').click();
    const channel=helper.locator('[data-channel="collaboration"][data-invite="'+doomed+'"]');
    await channel.getByLabel('发言内容').fill('只在本邀请讨论');
    await button(channel,'发送发言').click();
    const deliver=await delayed.promise;
    const editor=channel.getByLabel('发言内容');
    await editor.fill('');await editor.fill('只在本邀请讨论');
    await secondTab.click();
    deliver();
    assert.equal(await helper.getByLabel('发言内容').inputValue(),'另一份邀请的草稿');
    await firstTab.click();
    await channel.locator('.send[aria-busy="false"]').waitFor();
    assert.equal(await editor.inputValue(),'只在本邀请讨论','a late receipt cannot consume retyped text');
    await peerTab.locator('.chat-unread').waitFor();
    assert.equal(await peerTab.locator('.chat-unread').innerText(),'1');
    await peerTab.click();
    await firstPeer.locator('[data-invite="'+doomed+'"] li').filter({hasText:'只在本邀请讨论'}).waitFor();
    assert.equal(await peerTab.locator('.chat-unread').count(),0);
    // An unedited draft must still clear on its own receipt, even with another invitation open.
    await editor.fill('本组第二条消息');
    await button(channel,'发送发言').click();
    await firstPeer.locator('[data-invite="'+doomed+'"] li').filter({hasText:'本组第二条消息'}).waitFor();
    await helper.waitForFunction(el=>el.value==='',await editor.elementHandle());
    await secondTab.click();
    assert.equal(await helper.getByLabel('发言内容').inputValue(),'另一份邀请的草稿');
    await firstTab.click();
    assert.equal(await helper.getByLabel('发言内容').inputValue(),'');
    await button(helper,'关闭聊天').click();
    await helper.setViewportSize({width:1280,height:800});
    const otherGroup=pages[villagers[4]];
    assert.equal(await otherGroup.locator('[data-chat-tab="invite/'+doomed+'"]').count(),0);
    await openChat(otherGroup);
    await otherGroup.locator('[data-chat-tab^="invite/"]').click();
    assert.equal(await otherGroup.getByText('只在本邀请讨论',{exact:false}).count(),0);
    let reached, resume;
    const interrupted=new Promise(resolve=>{reached=resolve;});
    const canReconnect=new Promise(resolve=>{resume=resolve;});
    let intercepted=0;
    await forwardSocket(helper,server.url,server.url,(m,route,upstream)=>{
        if (m.data?.decision_id===doomed && m.data.action==='decision') {
            intercepted++; route.close(); upstream.close(); reached(); return false;
        }
        if(intercepted && m.op==='reconnect') return canReconnect;
    });
    await helper.reload();
    const form=helper.locator('[data-decision="'+doomed+'"]');
    await invitation.click();
    await button(form,'确认答复').click(); await interrupted;
    const target=pages[villagers[1]];
    await button(target,'房间管理').click();
    await button(target,'离开房间').click(); await target.locator('[data-confirm]').click();
    await target.getByRole('heading',{name:'游戏大厅'}).waitFor(); resume();
    // The intercepted reply never reached the server. The newer snapshot retires its unused sequence.
    await helper.locator('[data-submit-state="action_invalidated"]').waitFor({timeout:15000});
    assert.equal(await helper.locator('[data-action="decision"]').count(),1);
    assert.equal(await form.count(),0);
    assert.equal(await activeCard.getAttribute('data-decision'),surviving);
    await button(activeCard,'确认答复').click();
    await helper.locator('[data-submit-state="accepted"]').waitFor();
    assert.equal(intercepted,1);
});

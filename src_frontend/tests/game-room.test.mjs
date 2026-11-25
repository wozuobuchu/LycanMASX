import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gameServer } from './game-server.mjs';
import { openReleaseBrowser } from './release-browser.mjs';
import { button, configure, createTable, enter, forwardSocket, player, seatAndReady } from './room-browser.mjs';


test('lobby administrator closes the selected room once across a lost receipt and reconnection', {timeout:90000}, async t => {
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const hosts = await Promise.all(['甲房主','乙房主'].map(name => player(context,origin,server.url,name)));
    const rooms = await Promise.all(hosts.map(async host => {
        await button(host,'创建房间').click();
        const table = host.locator('.live-table');
        await table.waitFor();
        return table.getAttribute('data-room');
    }));
    const admin = await player(context,origin,server.url,'管理员',{admin:true,bot:true});
    const id = BigInt((await admin.locator('.player-identity small').innerText()).slice(4));
    assert.equal((id >> 56n) & 7n, 7n);
    const writes = [];
    let drop = true;
    await forwardSocket(admin,server.url,server.url,m => { writes.push(m); }, (m,route) => {
        if (drop && m.op==='close_room' && m.ok) {
            drop = false;
            route.close();
            return false;
        }
    });
    await admin.reload();
    const row = (page,id) => page.locator('[data-room-id="'+id+'"]');
    await button(row(admin,rooms[0]),'关房').click();
    await hosts[0].getByRole('heading',{name:'游戏大厅'}).waitFor();
    await row(admin,rooms[0]).waitFor({state:'detached'});
    await button(row(admin,rooms[1]),'关房').waitFor();
    assert.equal(await button(row(hosts[0],rooms[1]),'关房').count(),0);
    assert.equal(drop,false);
    assert.ok(writes.filter(m => m.op==='reconnect').length >= 2);
    assert.deepEqual(writes.filter(m => ['switch_room','close_room','join_room'].includes(m.op)).map(m => [m.op,m.room_id]),
        [['switch_room',rooms[0]],['close_room',undefined]]);
    const selection = writes.findIndex(m => m.op==='switch_room');
    assert.equal(writes[selection+1].op,'close_room');
    assert.equal(await hosts[1].locator('.live-table').getAttribute('data-room'),rooms[1]);
});

test('64 peaceful rounds publish one draw, reveal the cards and allow the same room to redeal', {timeout:240000}, async t => {
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const host = await player(context,origin,server.url,'平局房主');
    await button(host,'创建房间').click();
    await host.locator('.live-table').waitFor();
    const room = await host.locator('.live-table').getAttribute('data-room');
    await configure(host,'six_player_open');
    const players = await Promise.all(Array.from({length:6}, (_,i) => player(context,origin,server.url,'席'+i)));
    await Promise.all(players.map(p => enter(p,room)));
    await seatAndReady(players,6);
    await button(host,'开始发牌').click();
    const phase = host.locator('.live-phase');
    await phase.waitFor();
    const nights = new Set();
    for (let i = 0; i < 2000; ++i) {
        const state = await host.locator('.phase-panel').evaluate(el => ({
            window:el.dataset.window, night:el.querySelector('.phase-copy small').textContent.match(/第 (\d+) 夜/)?.[1],
        }));
        if (!state.window) break;
        if (state.night) nights.add(Number(state.night));
        await server.advance(190000);
        await host.waitForFunction(id => document.querySelector('.phase-panel').dataset.window !== id, state.window, {polling:20});
    }
    assert.deepEqual([...nights],Array.from({length:64},(_,i)=>i+1));
    const result = host.locator('[data-outcome="round_limit_draw"]');
    await result.locator('summary').click();
    await result.getByText('已达 64 回合，本局平局',{exact:true}).waitFor();
    const entries = await result.locator('ol li').allTextContents();
    assert.equal(entries.length,6);
    assert.ok(entries.every(text => /狼人|平民|预言家|猎人/.test(text)));
    const bulletin = host.locator('.chat-history li.judge').filter({hasText:'已达 64 回合，本局平局'});
    await bulletin.waitFor();
    assert.equal(await bulletin.count(),1);
    await seatAndReady(players,6);
    await button(host,'开始发牌').click();
    await phase.getByText('第 1 夜',{exact:true}).waitFor();
});

test('two game servers retain separate identities through refresh and takeover', {timeout:120000}, async t => {
    const [a,b] = await Promise.all([gameServer(t),gameServer(t)]);
    const {context,origin} = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.goto(origin);
    const defaultUrl = await page.locator('.game-form small').first().innerText();
    await forwardSocket(page,defaultUrl,a.url);
    const nameA = '甲服"狐狸';
    await page.getByLabel('昵称').fill(nameA);
    await button(page,'注册并进入大厅').click();
    await page.getByRole('heading',{name:'游戏大厅'}).waitFor();
    const currentPlayer = p => p.getByRole('group',{name:'当前玩家'});
    await currentPlayer(page).getByText(nameA,{exact:true}).waitFor();
    assert.equal(await page.getByText('切换服务器',{exact:true}).count(),0);
    await page.getByRole('link',{name:'牌桌',exact:true}).click();
    await page.getByRole('status').filter({hasText:'请先在大厅创建或加入房间'}).waitFor();
    assert.equal(await page.getByRole('link',{name:'大厅',exact:true}).getAttribute('aria-current'),'page');
    await button(page,'创建房间').waitFor();
    await page.getByRole('link',{name:'大厅',exact:true}).click();
    await page.getByRole('status').filter({hasText:'请先在大厅创建或加入房间'}).waitFor({state:'detached'});
    await page.getByText('查看本服登录凭据',{exact:true}).click();
    const token = await page.getByLabel('本服身份令牌',{exact:true}).inputValue();
    const id = await page.locator('.game-box code').innerText();
    assert.equal(await currentPlayer(page).locator('small').innerText(),'UID ' + id);
    const other = await context.newPage();
    await forwardSocket(other,defaultUrl,a.url);
    await other.goto(origin);
    await other.getByText('使用已有身份凭据',{exact:true}).click();
    await other.getByLabel('用户 ID').fill(id);
    await other.getByLabel('身份令牌',{exact:true}).fill(token);
    await button(other,'使用凭据登录').click();
    await currentPlayer(other).getByText(nameA,{exact:true}).waitFor();
    await page.getByText('此身份已在另一连接打开').waitFor();
    // Previously deployed servers return only the room columns; the registering tab still knows its nickname.
    await forwardSocket(page,b.url,b.url,undefined,(message,route) => {
        if (message.op !== 'list_rooms' || !message.ok) return;
        delete message.display_name;
        route.send(JSON.stringify(message));
        return false;
    });
    await page.getByLabel('游戏服务器').selectOption('custom');
    await page.getByLabel('端口').fill(new URL(b.url).port);
    await page.getByLabel('昵称').fill('乙服');
    await button(page,'注册并进入大厅').click();
    await currentPlayer(page).getByText('乙服',{exact:true}).waitFor();
    await page.reload();
    await currentPlayer(page).getByText('乙服',{exact:true}).waitFor();
    page.once('dialog', dialog => dialog.accept());
    await button(currentPlayer(page),'注销身份').click();
    await page.getByLabel('昵称').waitFor();
    await page.getByLabel('游戏服务器').selectOption('default');
    await button(page,'恢复登录').click();
    await currentPlayer(page).getByText(nameA,{exact:true}).waitFor();
    assert.equal(await currentPlayer(page).locator('small').innerText(),'UID ' + id);
    await other.getByText('此身份已在另一连接打开').waitFor();
    await page.getByRole('link',{name:'牌桌',exact:true}).click();
    await button(page,'创建房间').click();
    await page.getByRole('list',{name:'牌桌信息'}).waitFor();
    assert.equal(await page.getByText('请先在大厅创建或加入房间，再进入牌桌。').count(),0);
    await button(page,'房间管理').click();
    await button(page,'离开房间').click();
    await currentPlayer(page).getByText(nameA,{exact:true}).waitFor();
    await page.getByRole('link',{name:'复盘',exact:true}).click();
    await page.getByRole('heading',{name:'对局复盘'}).waitFor();
    assert.equal(await button(page,'注销身份').count(),0);
    await page.getByRole('link',{name:'返回大厅'}).click();
    const logout=button(currentPlayer(page),'注销身份');
    page.once('dialog',dialog=>dialog.dismiss()); await logout.click();
    await currentPlayer(page).getByText(nameA,{exact:true}).waitFor();
    page.once('dialog',dialog=>dialog.accept()); await logout.click();
    await page.getByLabel('昵称').waitFor();
});

test('unreachable address can be corrected and a selected room can close before joining', {timeout:90000}, async t => {
    const server = await gameServer(t);
    const {context,origin} = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.goto(origin);
    await page.getByLabel('游戏服务器').selectOption('custom');
    await page.getByLabel('服务器地址').fill('127.0.0.1');
    await page.getByLabel('端口').fill('1');
    await page.getByLabel('昵称').fill('选房玩家');
    await button(page,'注册并进入大厅').click();
    await page.getByRole('status').filter({hasText:'连接'}).waitFor();
    assert.equal(await page.getByLabel('昵称').inputValue(),'选房玩家');
    await page.getByLabel('端口').fill(new URL(server.url).port);
    const host = await player(context,origin,server.url,'房主');
    await button(host,'创建房间').click();
    await host.locator('.live-table').waitFor();
    await forwardSocket(page,server.url,server.url,async m => {
        if (m.op !== 'join_room') return;
        host.once('dialog', dialog => dialog.accept());
        await button(host,'房间管理').click();
        await button(host,'关闭房间').click();
        await host.getByRole('heading',{name:'游戏大厅'}).waitFor();
    });
    await button(page,'注册并进入大厅').click();
    const roomInfo = page.getByRole('list',{name:'房间信息'});
    await roomInfo.getByText('可入座',{exact:true}).waitFor();
    assert.equal(await roomInfo.getByRole('listitem').count(),5);
    assert.ok(!(await roomInfo.innerText()).includes('·'));
    const row = page.locator('[data-room-id]').first();
    await row.getByText('空闲',{exact:true}).waitFor();
    for (const width of [1280,320]) {
        await page.setViewportSize({width,height:680});
        const refresh = await button(page,'刷新房间').boundingBox();
        const firstRow = await row.boundingBox();
        assert.ok(firstRow.y - (refresh.y + refresh.height) >= 12, 'Refresh touches the first room divider');
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    }
    await button(page,'进入房间').click();
    await page.getByRole('status').filter({hasText:/关闭|选房|房间/}).waitFor();
    await button(page,'创建房间').waitFor();
});

test('a four-player room keeps its table route and publishes the bear result at dawn', {timeout:90000}, async t => {
    const server = await gameServer(t);
    const {context,origin} = await openReleaseBrowser(t);
    const host = await player(context,origin,server.url,'房主');
    await button(host,'创建房间').click();
    await configure(host,'six_player_open');
    await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    const count = name => host.getByRole('spinbutton',{name,exact:true});
    await count('平民').fill('1');
    await count('猎人').fill('0');
    await count('预言家').fill('0');
    const apply = button(host,'应用配牌与房规');
    assert.ok(await apply.isDisabled());
    await count('熊').fill('1');
    await host.getByLabel('首夜狼刀').uncheck();
    await host.getByLabel('胜利条件').selectOption('eliminate_faction');
    await apply.click();
    const table = host.locator('.live-table[data-preset="custom"]');
    await table.waitFor();
    await button(host,'关闭配置').click();
    assert.equal(await table.locator('.seat-wrap').count(),4);
    const room = await table.getAttribute('data-room');
    const pages = [host];
    for (let seat = 1; seat < 4; ++seat) {
        const guest = await player(context,origin,server.url,'玩家' + seat);
        await enter(guest,room);
        pages.push(guest);
    }
    await seatAndReady(pages,3);
    const start = button(host,'开始发牌');
    assert.equal(await start.count(),0);
    await seatAndReady(pages,4);
    await start.click();
    await host.locator('.live-table[data-running="true"]').waitFor();
    await host.getByRole('link',{name:'大厅',exact:true}).click();
    await host.getByText(/当前仍在房间/).waitFor();
    assert.equal(new URL(host.url()).hash,'#/table');
    assert.equal(await host.locator('.main-nav [aria-current="page"]').innerText(),'牌桌');
    const roar = table.getByText(/听到了熊的咆哮/);
    for (let i=0; i<40 && !await roar.count(); ++i) {
        const window = await table.locator('.live-phase').getAttribute('data-window');
        await server.advance(190000);
        await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,window);
    }
    await roar.waitFor();
});

test('every room configuration seats and readies its players using the release UI', {timeout:600000}, async t => {
    const server = await gameServer(t);
    const {context,origin} = await openReleaseBrowser(t);
    const {host,pages,room,presets} = await createTable(context,origin,server.url);
    await host.setViewportSize({width:320,height:680});
    assert.ok(await host.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    const wolves = host.getByRole('spinbutton',{name:'狼人',exact:true});
    await wolves.fill('-1');
    await button(host,'应用配牌与房规').click();
    await host.getByRole('dialog',{name:'配牌与房规'}).getByRole('status').filter({hasText:'deck.werewolf'}).waitFor();
    assert.equal(await wolves.getAttribute('aria-invalid'),'true');
    await wolves.fill('4');
    await button(host,'关闭配置').click();
    await host.setViewportSize({width:1280,height:800});
    for (const key of [...presets,'custom']) {
        await configure(host,key === 'custom' ? 'awakened_witch' : key,key === 'custom');
        const count = await host.locator('.seat-wrap').count();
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

test('room tools overlay the same table and chat signatures survive seat changes', {timeout:90000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t,{hasTouch:true});
    const name='春·鹿', host=await player(context,origin,server.url,name,{avatar:0});
    assert.ok(await host.locator('#tool-guide').isVisible());
    await button(host,'创建房间').click(); await host.locator('.live-table').waitFor();
    const room=await host.locator('.live-table').getAttribute('data-room');
    const guest=await player(context,origin,server.url,'读者'); await enter(guest,room);
    const input=host.getByLabel('发言内容');
    assert.equal(await input.getAttribute('placeholder'),'全房可见');
    const avatar=await host.getByRole('article',{name:'观战席 '+name,exact:true}).locator('.animal use').getAttribute('href');
    assert.match(avatar, /#owl$/);
    for (const [index,seat] of [null,0,3].entries()) {
        const label=seat===null ? '观战' : seat+' 号席';
        if(seat!==null) {
            await host.locator('[data-sit="'+seat+'"]').click();
            await guest.getByRole('article',{name:label+' '+name,exact:true}).waitFor();
        }
        const body='消息·'+index;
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
        if(width===320) {
            await panel.getByRole('list',{name:'角色图鉴'}).getByRole('button').first().click();
            await host.locator('dialog:modal').waitFor();
            await host.keyboard.press('Escape'); await host.locator('dialog:modal').waitFor({state:'detached'});
            assert.ok(await panel.isVisible());
        }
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
    await host.getByRole('heading',{name:'游戏大厅'}).waitFor(); assert.ok(await host.locator('#tool-guide').isVisible());
    await guest.locator('.chat-history .system').filter({hasText:name+' 离开了房间'}).waitFor();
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
    for(const width of [1440,768,320]) {
        await page.setViewportSize({width,height:800});
        await page.waitForFunction(compact=>!!document.querySelector('.drawer-tools')===compact,width<900);
        const gear=button(page,'配牌与房规');
        const hit=await gear.boundingBox(), icon=await gear.locator('svg').boundingBox();
        assert.ok(hit.width>=44 && hit.height>=44);
        assert.deepEqual([icon.width,icon.height],[20,20]);
        await target.click(); assert.ok(await card.locator('[data-accept]').isEnabled());
        await target.click(); assert.ok(await card.locator('[data-accept]').isDisabled());
        const roster=await page.locator('.members').boundingBox(), turn=await card.boundingBox();
        assert.ok(turn.y+turn.height<=roster.y+1 || roster.y+roster.height<=turn.y+1);
        assert.ok(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
    }
    await target.click(); await card.locator('[data-accept]').click();
    await page.locator('[data-submit-state="accepted"]').waitFor();
});

test('sixteen members use the responsive table, private channels and role-specific menus', {timeout:240000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const {host,pages,room}=await createTable(context,origin,server.url);
    const admin=await context.newPage();
    await admin.goto(origin);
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
    await button(host,'应用配牌与房规').click(); await host.locator('[data-preset="custom"]').waitFor();
    await button(host,'关闭配置').click();
    assert.equal(await host.locator('.member-more').count(),16);
    assert.ok(await button(pages[0],'配牌与房规').isDisabled());
    assert.ok(await button(admin,'配牌与房规').isEnabled());
    async function inspectMenu(page,kick,enabled) {
        await button(page,'管理成员 '+longName).click();
        assert.equal(await button(page,kick).isEnabled(),enabled);
        await page.keyboard.press('Escape');
    }
    await inspectMenu(host,'踢出',true);
    await inspectMenu(pages[0],'踢出',false);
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

    await pages[0].getByLabel('发言内容').fill('留在原位'); await button(pages[0],'发送发言').click();
    await log.getByText('留在原位',{exact:true}).waitFor({state:'attached'});
    await button(host,'有新消息 ↓').click();
    const directory=new URL('../build/test-results/',import.meta.url); await mkdir(directory,{recursive:true});
    async function layouts(page,phase) {
        assert.equal(await page.locator('.phase-panel').getAttribute('data-scene'),phase==='result' ? 'waiting' : phase);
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
    await host.locator('[data-step="idol"]').waitFor();
    const role=await Promise.all(pages.slice(0,6).map(p=>p.locator('[data-hand]').getAttribute('data-hand')));
    const maiden=pages[role.indexOf('lonely_maiden')], card=maiden.locator('[data-skill="choose_idol"]');
    assert.ok(await card.locator('[data-skip]').isDisabled()); assert.ok(await card.locator('[data-accept]').isDisabled());
    await layouts(maiden,'night');
    await maiden.setViewportSize({width:320,height:720});
    const target=maiden.locator('[data-target-seat]').last();
    await target.click(); assert.ok(await card.locator('[data-accept]').isEnabled());
    await target.click(); assert.ok(await card.locator('[data-accept]').isDisabled());
    await target.focus(); await maiden.keyboard.press('Space');
    const selected=await target.getAttribute('data-target-seat');
    await maiden.reload();
    await maiden.locator('[data-target-seat="'+selected+'"][aria-pressed="true"]').waitFor();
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
    const wolves=pages.slice(0,6).filter((_,i)=>role[i]==='werewolf');
    assert.equal(wolves.length,2);
    const [writer,reader]=wolves;
    assert.equal(await maiden.locator('[data-chat-tab="faction"]').count(),0);
    await reader.setViewportSize({width:320,height:720});
    await button(reader,'打开聊天').click();
    await reader.locator('[data-chat-tab="main"]').click();
    await button(reader,'关闭聊天').click();
    await writer.locator('[data-chat-tab="faction"]').click();
    await writer.getByLabel('发言内容').fill('仅狼队可见');
    await button(writer,'发送发言').click();
    const faction=reader.locator('[data-chat-tab="faction"]');
    await reader.waitForFunction(()=>document.querySelector('[data-chat-tab="faction"] .chat-unread')?.textContent==='1');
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
    const member=button(host,'管理成员 玩家6');
    const uid=(await member.getAttribute('popovertarget')).slice('member-menu-'.length);
    await button(observer,'房间管理').click();
    observer.once('dialog',d=>d.accept()); await button(observer,'离开房间').click();
    await member.waitFor({state:'detached'});
    assert.equal(await line.locator('strong').innerText(),'玩家6');
    await host.locator('[data-chat-tab="main"]').click();
    const notices=host.locator('.chat-history .system');
    await notices.filter({hasText:'玩家6 离开了房间'}).waitFor();
    await host.reload();
    await notices.filter({hasText:'UID '+uid+' 离开了房间'}).waitFor();
    await host.locator('[data-chat-tab="spectator"]').click();
    assert.equal(await line.locator('strong').innerText(),'UID '+uid);
    await host.getByLabel('发言内容').fill('未发送的观战草稿');
    for(let i=0;i<50;i++){
        const phase=host.locator('.live-phase');
        if(await phase.getAttribute('data-phase')==='day_speech') break;
        const id=await phase.getAttribute('data-window'); await server.advance(190000);
        await host.waitForFunction(old=>document.querySelector('.live-phase')?.dataset.window!==old,id);
    }
    const speaking=await Promise.all(pages.slice(0,6).map(p=>p.locator('[data-action="end_speech"]').count()));
    const speaker=pages[speaking.indexOf(1)]; assert.ok(speaker);
    await layouts(speaker,'day');
    await button(admin,'管理成员 '+longName).click();
    admin.once('dialog',d=>d.accept()); await button(admin,'强制踢出').click();
    await button(host,'管理成员 '+longName).waitFor({state:'detached'});
    await host.locator('[data-chat-tab="main"]').click();
    await notices.filter({hasText:longName+' 已被移出'}).waitFor();
    await spectator.click();
    await button(admin,'房间管理').click(); admin.once('dialog',d=>d.accept()); await button(admin,'中止本局').click();
    await host.locator('[data-outcome="administrator_abort"] summary').click();
    assert.equal(await host.getByLabel('发言内容').inputValue(),'');
    assert.equal(await host.locator('.chat-history').getByText('仅观战席能阅读').count(),0);
    await layouts(host,'result');
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { gameServer } from '../game-server.mjs';
import { openReleaseBrowser } from '../release-browser.mjs';
import { button, forwardSocket, player } from '../room-browser.mjs';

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
    let drop = true, rejectSelection = true;
    const selected = Promise.withResolvers(), release = Promise.withResolvers();
    t.after(()=>release.resolve());
    await forwardSocket(admin,server.url,server.url,(m,route) => {
        writes.push(m);
        if (rejectSelection && m.op==='switch_room') {
            route.send(JSON.stringify({op:m.op,request_id:m.request_id,ok:false,error:'busy'}));
            return false;
        }
        if (rejectSelection && m.op==='close_room') return false;
    }, async (m,route) => {
        if (m.op==='switch_room' && m.ok) {
            selected.resolve();
            await release.promise;
        }
        if (drop && m.op==='close_room' && m.ok) {
            drop = false;
            route.close();
            return false;
        }
    });
    await admin.reload();
    const row = (page,id) => page.locator('[data-room-id="'+id+'"]');
    await button(row(admin,rooms[1]),'关房').click();
    await admin.getByText('服务器繁忙，请稍后重试',{exact:true}).waitFor();
    assert.deepEqual(writes.filter(m=>['switch_room','close_room'].includes(m.op)).map(m=>m.op),['switch_room']);
    rejectSelection = false;
    await button(row(admin,rooms[0]),'关房').click();
    await selected.promise;
    try {
        const nav = admin.getByRole('navigation',{name:'主导航'});
        await nav.getByRole('link',{name:'复盘'}).click();
        await admin.getByRole('heading',{name:'对局复盘'}).waitFor();
        await nav.getByRole('link',{name:'大厅'}).click();
        await row(admin,rooms[1]).waitFor();
        assert.ok(await button(row(admin,rooms[1]),'关房').isDisabled());
        assert.ok(await button(row(admin,rooms[1]),'进入房间').isDisabled());
        assert.equal(writes.filter(m=>m.op==='close_room').length,0);
    } finally { release.resolve(); }
    await hosts[0].getByRole('heading',{name:'游戏大厅'}).waitFor();
    await row(admin,rooms[0]).waitFor({state:'detached'});
    await button(row(admin,rooms[1]),'关房').waitFor();
    assert.equal(await button(row(hosts[0],rooms[1]),'关房').count(),0);
    assert.equal(drop,false);
    assert.ok(writes.filter(m => m.op==='reconnect').length >= 2);
    assert.deepEqual(writes.filter(m => ['switch_room','close_room','join_room'].includes(m.op)).map(m => [m.op,m.room_id]),
        [['switch_room',rooms[1]],['switch_room',rooms[0]],['close_room',undefined]]);
    assert.equal(await hosts[1].locator('.live-table').getAttribute('data-room'),rooms[1]);
});

test('two game servers retain separate identities through refresh and takeover', {timeout:120000}, async t => {
    const [a,b] = await Promise.all([gameServer(t),gameServer(t)]);
    const {context,origin} = await openReleaseBrowser(t);
    const page = await context.newPage();
    await page.goto(origin);
    await button(page,'进入游戏').click();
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
    await button(other,'进入游戏').click();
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
    await button(page,'进入游戏').click();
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

import assert from 'node:assert/strict';
import test from 'node:test';
import { roles, templates, skills } from '../src/data/catalog.ts';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gameServer, readGameWindow } from './game-server.mjs';
import { openReleaseBrowser } from './release-browser.mjs';
import { openChat, button, configure, createTable, currentSpeaker, enter, forwardSocket, player, sampleCourt, seatAndReady, toggleCardLock } from './room-browser.mjs';

test('live judge banners keep actions available and reveal inspection results only to their owner', {timeout:90000}, async t => {
    const server = await gameServer(t);
    const {context,origin} = await openReleaseBrowser(t);
    const host = await player(context,origin,server.url,'播报观战');
    await button(host,'创建房间').click();
    await configure(host,'six_player_open');
    const room = await host.locator('.live-table').getAttribute('data-room');
    const players = await Promise.all(Array.from({length:6},(_,i)=>player(context,origin,server.url,'播报席'+i)));
    await Promise.all(players.map(p=>enter(p,room)));
    await seatAndReady(players,6);
    const previews = new URL('../build/test-results/',import.meta.url);
    await mkdir(previews,{recursive:true});
    // Freeze presentation time across the context while the real fixture continues to accept commands.
    const now = Date.now();
    await host.clock.install({time:now-10000});
    await host.clock.pauseAt(now);
    await button(host,'开始发牌').click();
    const opening = host.locator('.bulletin[data-motion="night"]');
    await opening.getByText('第 1 夜 入夜 夜间行动',{exact:true}).waitFor();
    await opening.scrollIntoViewIfNeeded();
    await host.locator('.flights img').last().waitFor({state:'attached'});
    assert.equal(await host.locator('.flights img').count(),6);
    assert.equal(new Set(await host.locator('.flights img').evaluateAll(nodes=>nodes.map(el=>el.src))).size,1);
    assert.equal(await host.locator('.landscape .role-art,.landscape .apparition').count(),0);
    assert.ok(await opening.evaluate(el => {
        const box = el.getBoundingClientRect();
        const hit = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
        return el.closest('.members').contains(hit) && !el.contains(hit) &&
            [...document.querySelectorAll('.seat-wrap, .phase-copy time')].every(n=>n.getBoundingClientRect().top>=box.bottom-1);
    }), 'Public banners leave every target and the clock clear');
    assert.ok(await host.locator('.wing').evaluateAll(wings=>wings.length===2 &&
        wings.every(wing=>wing.scrollHeight<=wing.clientHeight+1)), 'Six seats fit the 1280 × 720 table without scrolling');
    await host.locator('.members').screenshot({animations:'disabled',path:fileURLToPath(new URL('judge-night-desktop.png',previews))});
    const roles = await Promise.all(players.map(p=>p.locator('[data-hand]').getAttribute('data-hand')));
    const seer = players[roles.indexOf('seer')];
    await seer.locator('.personal-art.dealing .deal-back').waitFor({state:'attached'});
    assert.equal(await host.locator('.personal-art .role-art, .deal-back').count(),0);
    // The container query uses subpixel widths. Opening a drawer must not persist across desktop mode.
    const table = seer.locator('.live-table');
    await table.evaluate(el => el.style.width = '899.625px');
    await button(seer,'我的底牌').click();
    await seer.locator('.personal-column:modal').waitFor();
    await table.evaluate(el => el.style.width = '900px');
    await seer.locator('.personal-column[open]:not(:modal)').waitFor();
    await table.evaluate(el => el.style.width = '');
    for (const [seat, page] of players.entries()) {
        if (roles[seat] !== 'werewolf') continue;
        const teammate = roles.findIndex((role, other) => role === 'werewolf' && other !== seat);
        await page.locator('.seat-wrap').nth(teammate).getByText('互认狼队友',{exact:true}).waitFor();
        await openChat(page);
        await page.locator('[data-chat-tab="faction"]').waitFor();
        await button(page,'收起聊天').click();
    }
    assert.equal(await host.locator('.live-board').getByText('互认狼队友',{exact:true}).count(),0);
    assert.equal(await seer.locator('.live-board').getByText('互认狼队友',{exact:true}).count(),0);
    const inspect = seer.locator('.turn-card[data-skill="inspect_alignment"]');
    await seer.setViewportSize({width:360,height:740});
    await button(seer,'我的底牌').waitFor();
    assert.equal(await seer.locator('.side-sheet[open]').count(),0);
    for (let i=0; i<15; i++) {
        const view = await readGameWindow(seer);
        if (await inspect.count()) break;
        await server.advance(view);
        await seer.waitForFunction(w=>document.querySelector('.live-phase')?.dataset.window!==w,view.window);
    }
    await inspect.waitFor();
    const target = seer.locator('[data-target-seat]').first();
    const selected = await target.getAttribute('data-target-seat');
    await target.click();
    await seer.evaluate(() => {
        document.querySelector('[data-accept]').addEventListener('click', () => {
            document.body.dataset.bulletinAtAction = document.querySelector('.bulletin')?.dataset.motion ?? '';
        }, {once:true});
    });
    await inspect.locator('[data-accept]').click();
    await seer.locator('[data-submit-state="accepted"]').waitFor();
    assert.ok(await seer.locator('body').getAttribute('data-bulletin-at-action'));
    const secret = seer.locator('.bulletin[data-stream="private"][data-motion="knowledge"]').filter({hasText:'阵营'});
    await seer.locator('summary').filter({hasText:'私有知识 2'}).waitFor({state:'attached'});
    while (!await secret.count() && await seer.locator('.bulletin').count()) await seer.clock.fastForward(2000);
    await secret.waitFor();
    assert.doesNotMatch(await secret.innerText(),/已提交/);
    assert.match(await secret.innerText(),/仅你可见/);
    assert.ok((await secret.innerText()).includes(selected+' 号'));
    assert.equal(await seer.locator('.judge-mark[data-motion="knowledge"]').count(),0);
    assert.equal(await seer.locator('.members [data-stream="private"]').count(),0);
    assert.equal(await seer.locator('.player-dock .personal-notice .bulletin[data-motion="knowledge"]').count(),1);
    assert.equal(await host.locator('.bulletin[data-stream="private"]').count(),0);
    const text = await secret.locator('strong').innerText();
    const previousKnowledge = seer.locator('.bulletin[data-stream="private"][data-seq="'+await secret.getAttribute('data-seq')+'"]');
    for (const page of [host,seer]) assert.equal(await page.locator('.chat-history').getByText(text,{exact:true}).count(),0);
    await seer.emulateMedia({reducedMotion:'reduce'});
    for (const region of ['.personal-notice','.landscape']) {
        assert.deepEqual(await seer.locator(region).evaluate(el=>el.getAnimations({subtree:true}).map(a=>a.animationName)),[]);
    }
    assert.ok(await secret.isVisible());
    const phase = await seer.locator('.phase-copy').boundingBox();
    const banner = await secret.boundingBox(), timer = await seer.locator('.phase-copy time').boundingBox();
    assert.ok(phase.y+phase.height <= banner.y);
    assert.ok(banner.x >= 0 && banner.x+banner.width <= 360 && timer.y+timer.height <= banner.y,JSON.stringify({banner,timer}));
    await seer.locator('.personal-notice').screenshot({animations:'disabled',path:fileURLToPath(new URL('judge-knowledge-mobile.png',previews))});
    await seer.getByRole('link',{name:'复盘',exact:true}).click();
    await seer.getByRole('link',{name:'返回牌桌',exact:true}).click();
    await seer.locator('.live-table').waitFor();
    assert.equal(await previousKnowledge.count(),0);
    await seer.reload();
    await seer.locator('.live-table').waitFor();
    await button(seer,'我的底牌').click();
    await seer.locator('.table-fold summary').click();
    await seer.locator('.fold-body li').filter({hasText:'已提交'}).filter({hasText:selected+' 号'}).waitFor();
    await seer.locator('.fold-body li').filter({hasText:text}).waitFor();
    assert.equal(await previousKnowledge.count(),0);
    assert.equal(await seer.locator('.deal-back').count(),0);
    await button(seer,'关闭底牌').click();

    // A single cast across multiple rows should stay clear of card text after a resize.
    let sawSpeaker=false;
    let ballotWindow;
    for (let i=0; i<20; ++i) {
        const view = await readGameWindow(host);
        if (view.phase==='exile_vote') {ballotWindow=view;break;}
        const talker=host.locator('.seat.speaking');
        if (await talker.count()) {
            const face=host.locator('.orator');
            assert.equal(await face.getAttribute('data-speaker'),await talker.evaluate(el=>el.closest('.seat-wrap').dataset.place));
            assert.equal(await face.locator('use').getAttribute('href'),await talker.locator('.animal use').getAttribute('href'));
            assert.equal(await face.locator('.role-art').count(),0);
            if (!sawSpeaker) {
                const original=host.viewportSize();
                for (const [width,height] of [[1440,930],[1100,520],[390,844],[320,568]]) {
                    await host.setViewportSize({width,height});
                    assert.ok(await face.evaluate(el=>{
                        const plate=el.getBoundingClientRect();
                        const timer=el.closest('.landscape').querySelector('time').getBoundingClientRect();
                        const row=['b','strong','.signal'].map(selector=>el.querySelector(selector).getBoundingClientRect());
                        return getComputedStyle(el).pointerEvents==='none' &&
                            (plate.bottom<=timer.top || plate.left>=timer.right) &&
                            Math.max(...row.map(box=>box.top)) < Math.min(...row.map(box=>box.bottom)) &&
                            row.every((box,i)=>box.width>0 && box.top>=plate.top && box.bottom<=plate.bottom &&
                                box.left>=(i ? row[i-1].right : plate.left) && box.right<=plate.right);
                    }), 'Speaker overlay should fit on one line and leave the clock clear at '+width);
                }
                await host.setViewportSize(original);
                sawSpeaker=true;
            }
        }
        await server.advance(view);
        await host.waitForFunction(w=>document.querySelector('.live-phase')?.dataset.window!==w,view.window);
    }
    assert.ok(sawSpeaker);
    assert.ok(ballotWindow);
    assert.equal(await host.locator('.orator').count(),0);
    const voter = players[0];
    await voter.locator('[data-action="vote"]').waitFor();
    await voter.locator('[data-target-seat="5"]').click();
    await button(voter,'确认投票').click();
    await voter.locator('[data-submit-state="accepted"]').waitFor();
    await voter.locator('.turn-result').getByText('已投给 5 号',{exact:true}).waitFor();
    assert.equal(await host.locator('.ballot-links').count(),0);
    await server.advance(ballotWindow);
    await openChat(host);
    await host.locator('.chat-history details').filter({hasText:'放逐投票 公开票型'}).first().waitFor();
    await button(host,'收起聊天').click();
    const trace = host.locator('.ballot-links .trace');
    for (let n=0; n<30 && !await trace.count(); n++) await host.clock.fastForward(2000);
    assert.equal(await trace.count(),1);
    for (const width of [1440,320]) {
        await host.setViewportSize({width,height:760});
        await host.waitForFunction(compact => !!document.querySelector('.drawer-tools')===compact,width<900);
        // Wait for the board's ResizeObserver and Svelte to paint the new path.
        await host.locator('.live-board').screenshot({animations:'disabled',path:fileURLToPath(new URL('judge-votes-'+width+'.png',previews))});
        assert.ok(await trace.evaluate(path => {
            const svg = path.ownerSVGElement.getBoundingClientRect();
            const text = [...document.querySelectorAll('.seat-wrap :is(.seat-body,.face)')].map(el=>el.getBoundingClientRect());
            const length = path.getTotalLength();
            for (let i=0; i<=length; i+=3) {
                const p = path.getPointAtLength(i), x = p.x + svg.x, y = p.y + svg.y;
                if (text.some(b=>x>=b.left && x<=b.right && y>=b.top && y<=b.bottom)) return false;
            }
            return getComputedStyle(path).pointerEvents === 'none';
        }));
    }
    await host.reload();
    await host.locator('.live-table').waitFor();
    assert.equal(await trace.count(),0);
    assert.equal(await host.locator('.flights,.impact,.apparition').count(),0);
});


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

test('16 peaceful rounds publish one draw, reveal the cards and allow the same room to redeal', {timeout:240000}, async t => {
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
    const markedSeat = players[0].locator('.seat-wrap').nth(1);
    await markedSeat.getByRole('button',{name:'管理成员 席1'}).click();
    await button(markedSeat,'标为狼人').click();
    await markedSeat.getByRole('img',{name:'我的标记：狼人'}).waitFor();
    const nights = new Set();
    for (let i = 0; i < 2000; ++i) {
        const state = await host.locator('.phase-panel').evaluate(el => ({
            room:el.closest('.live-table').dataset.room, game:el.closest('.live-table').dataset.game,
            window:el.dataset.window, night:el.querySelector('.phase-copy small').textContent.match(/第 (\d+) 夜/)?.[1],
        }));
        if (!state.window) break;
        if (state.night) nights.add(Number(state.night));
        await server.advance(state);
        await host.waitForFunction(id => document.querySelector('.phase-panel').dataset.window !== id, state.window, {polling:20});
    }
    assert.deepEqual([...nights],Array.from({length:16},(_,i)=>i+1));
    const result = host.locator('[data-outcome="round_limit_draw"]');
    await result.getByText('已达 16 回合，本局平局',{exact:true}).waitFor();
    const entries = await result.locator('ol li').allTextContents();
    assert.equal(entries.length,6);
    assert.equal(await host.locator('.final-fan .role-art').count(),6);
    const settled = new URL('../build/test-results/',import.meta.url);
    await mkdir(settled,{recursive:true});
    for(const width of [320,1440]) {
        await host.setViewportSize({width,height:900});
        await host.waitForFunction(compact=>!!document.querySelector('.drawer-tools')===compact,width<900);
        const board = host.locator('.live-board');
        const before = await board.boundingBox();
        await host.locator('[data-outcome][open] summary').click();
        assert.ok(await result.locator('summary').evaluate(el=>document.activeElement===el));
        assert.deepEqual(await board.boundingBox(),before);
        await host.locator('.phase-panel').screenshot({animations:'disabled',path:fileURLToPath(new URL('settled-'+width+'.png',settled))});
        assert.ok(await host.locator('.landscape').evaluate(el=>{
            const bounds=el.getBoundingClientRect(), text=el.querySelector('.phase-copy h2').getBoundingClientRect();
            return [...el.querySelectorAll('.final-fan .role-art')].every(card=>{
                const r=card.getBoundingClientRect();
                return r.left>=bounds.left && r.right<=bounds.right && r.top>=bounds.top && r.bottom<=bounds.bottom &&
                    (r.left>=text.right || r.right<=text.left || r.bottom<=text.top);
            });
        }), 'settlement cards must fit above or beside the result');
        await result.locator('summary').click();
        assert.ok(await result.evaluate(el=>el.open));
        assert.deepEqual(await board.boundingBox(),before);
    }
    await host.locator('[data-outcome][open] summary').click();
    assert.ok(entries.every(text => /狼人|平民|预言家|猎人/.test(text)));
    await openChat(host);
    const bulletin = host.locator('.chat-history li.judge').filter({hasText:'已达 16 回合，本局平局'});
    await bulletin.waitFor();
    assert.equal(await bulletin.count(),1);
    await seatAndReady(players,6);
    await button(host,'开始发牌').click();
    await phase.getByText('第 1 夜',{exact:true}).waitFor();
    await markedSeat.locator('.face').waitFor();
    assert.equal(await markedSeat.locator('.seat-mark').count(),0);
    await button(markedSeat,'管理成员 席1').click();
    assert.ok(await button(markedSeat,'清除标记').isDisabled());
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

test('admin card locks follow the clicked copy, survive reconnect and expire on apply or settlement', {timeout:120000}, async t => {
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const host = await player(context,origin,server.url,'配牌房主');
    await button(host,'创建房间').click();
    await configure(host,'six_player_open');
    const room = await host.locator('.live-table').getAttribute('data-room');
    const admin = await player(context,origin,server.url,'锁牌管理员',{admin:true});
    await enter(admin,room);
    const deck = page => button(page,'配牌');
    const publicDeck = admin.getByRole('dialog',{name:'配牌',exact:true});
    const panel = admin.getByRole('dialog',{name:'配牌与房规',exact:true});
    const wolf1 = button(publicDeck,'狼人 第1张'), wolf2 = button(publicDeck,'狼人 第2张');
    const seer = button(publicDeck,'预言家 第1张');
    const marked = publicDeck.locator('.card-lock');
    await deck(admin).click();
    await toggleCardLock(admin,'狼人',1);
    assert.equal(await wolf1.locator('.card-lock svg').count(),1);

    const wolfDetail = admin.getByRole('dialog',{name:'狼人',exact:true});
    const nextCard = await wolf2.elementHandle();
    await wolf1.click();
    // Focus may already have moved by the time the native close event arrives.
    await wolfDetail.evaluate(async (dialog, nextCard) => {
        const closed = new Promise(resolve => dialog.addEventListener('close',resolve,{once:true}));
        dialog.close();
        nextCard.focus();
        await closed;
    },nextCard);
    assert.ok(await wolf2.evaluate(el => el === document.activeElement));
    await wolf2.press('Space');
    const lock = button(wolfDetail,'锁定这张牌');
    assert.equal(await lock.getAttribute('aria-pressed'),'false');
    await lock.press('Enter');
    assert.equal(await lock.getAttribute('aria-pressed'),'true');
    await admin.keyboard.press('Escape');
    await wolfDetail.waitFor({state:'detached'});
    assert.equal(await wolf1.locator('.card-lock').count(),0);
    assert.equal(await wolf2.locator('.card-lock').count(),1);
    await button(admin,'关闭配牌').click();

    // Reopening the deck and browsing another role preserves the locked copy.
    await deck(admin).click();
    await seer.click();
    await button(admin,'关闭角色详情').click();
    assert.equal(await wolf2.locator('.card-lock').count(),1);
    await toggleCardLock(admin,'狼人',2);
    assert.equal(await marked.count(),0);
    await toggleCardLock(admin,'预言家');
    await button(admin,'关闭配牌').click();
    await button(admin,'配牌与房规').click();
    const select = panel.getByLabel('板型',{exact:true});
    await select.selectOption('standard');
    await panel.getByText(/^已配 12 张/).waitFor();
    await button(admin,'关闭配置').click();
    await deck(admin).click();
    assert.equal(await seer.locator('.card-lock').count(),1);
    await admin.reload();
    await deck(admin).click();
    assert.equal(await seer.locator('.card-lock').count(),1);
    await deck(host).click();
    await button(host,'预言家 第1张').click();
    assert.equal(await button(host,'锁定这张牌').count(),0);
    await button(host,'关闭角色详情').click();
    await button(host,'关闭配牌').click();
    await button(host,'配牌与房规').click();
    await button(host,'应用配牌与房规').click();
    await marked.waitFor({state:'detached'});
    await toggleCardLock(admin,'预言家');
    await admin.goto('about:blank');
    await button(host,'应用配牌与房规').click();
    await button(host,'关闭配置').click();
    await admin.goto(origin);
    await deck(admin).click();
    assert.equal(await marked.count(),0,'replaying the last reset must invalidate a selection made before disconnect');
    await toggleCardLock(admin,'预言家');
    await button(admin,'关闭配牌').click();
    const others = await Promise.all(Array.from({length:5},(_,i)=>player(context,origin,server.url,'锁牌席'+i)));
    await Promise.all(others.map(p=>enter(p,room)));
    await seatAndReady([...others,admin],6);
    await button(admin,'开始发牌').click();
    await admin.locator('[data-hand="seer"]').waitFor();
    assert.deepEqual((await Promise.all([...others,admin].map(p=>p.locator('[data-hand]').getAttribute('data-hand')))).sort(),
        ['hunter','seer','villager','villager','werewolf','werewolf']);
    await button(host,'房间管理').click();
    assert.equal(await button(host,'关闭房间').count(),0);
    await button(admin,'房间管理').click();
    admin.once('dialog',d=>d.accept());
    await button(admin,'中止本局').click();
    await admin.locator('.live-table[data-running="false"]').waitFor();
    await deck(admin).click();
    assert.equal(await marked.count(),0);
    await toggleCardLock(admin,'预言家');
    await button(admin,'关闭配牌').click();
    await seatAndReady([...others,admin],6);
    await button(admin,'开始发牌').click();
    await admin.locator('[data-hand="seer"]').waitFor();
    const wolves = [];
    for (const peer of others) {
        if (await peer.locator('[data-hand]').getAttribute('data-hand') === 'werewolf') wolves.push(peer);
    }
    assert.equal(wolves.length,2);
    for (const wolf of wolves) {
        await button(wolf,'房间管理').click();
        wolf.once('dialog',d=>d.accept());
        await button(wolf,'离开房间').click();
    }
    await admin.locator('[data-outcome="victory"]').waitFor();
    await deck(admin).click();
    assert.equal(await marked.count(),0);
    await toggleCardLock(admin,'预言家');
    await button(admin,'关闭配牌').click();
    await button(admin,'房间管理').click();
    await button(admin,'离开房间').click();
    await button(admin,'创建房间').click();
    await deck(admin).click();
    assert.equal(await marked.count(),0);
});

test('public deck shows every card and the active rules to players and spectators', {timeout:120000}, async t => {
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const host = await player(context,origin,server.url,'配牌房主',{admin:true});
    await button(host,'创建房间').click();
    const room = await host.locator('.live-table').getAttribute('data-room');
    const mobile = await openReleaseBrowser(t,{hasTouch:true,viewport:{width:320,height:568}});
    const [guest,spectator] = await Promise.all([
        player(context,origin,server.url,'入座玩家'),
        player(mobile.context,mobile.origin,server.url,'看牌观众'),
    ]);
    // Distinguish the frozen match deck from the editable room configuration in the spectator's feed.
    let waitingConfiguration;
    await forwardSocket(spectator,server.url,server.url,undefined,(message,route) => {
        if (message.event !== 'room_snapshot') return;
        if (message.current_game) {
            message.configuration = waitingConfiguration;
            route.send(JSON.stringify(message));
            return false;
        }
        if (message.preset_key === 'standard') waitingConfiguration = message.configuration;
    });
    await spectator.reload();
    await Promise.all([enter(guest,room),enter(spectator,room)]);
    await guest.locator('[data-sit="1"]').click();
    const dialog = page => page.getByRole('dialog',{name:'配牌',exact:true});
    const cards = page => dialog(page).getByRole('list',{name:'角色牌'}).getByRole('listitem');
    const rules = page => dialog(page).getByRole('list',{name:'本局房规'}).getByRole('listitem');
    const standardRules = ['胜利条件 屠边','警长 开启','自爆吞警徽 固定双爆','出局亮牌 关闭','公开票型 开启',
        '首夜狼刀 开启','首夜魅惑 开启','女巫自救 禁止','同守同救 出局'];
    const previews = new URL('../build/test-results/',import.meta.url);
    await mkdir(previews,{recursive:true});

    for (const page of [host,guest,spectator]) {
        const trigger = button(page,'配牌');
        if (page === spectator) await trigger.tap();
        else await trigger.press('Enter');
        await dialog(page).getByText('标准场 12 张',{exact:true}).waitFor();
        const names = (await cards(page).allTextContents()).map(name=>name.trim());
        assert.deepEqual([...names].sort(),['狼人','狼人','狼人','狼人','平民','平民','平民','平民','预言家','女巫','猎人','愚者'].sort());
        assert.deepEqual(names.slice(names.indexOf('狼人'),names.indexOf('狼人')+4),Array(4).fill('狼人'));
        await cards(page).filter({hasText:'狼人'}).first().locator('img').evaluate(img=>img.decode());
        const fool = cards(page).filter({hasText:'愚者'}).locator('.role-art img');
        await fool.evaluate(img=>img.decode());
        assert.match(await fool.getAttribute('src'), /\/fool[-.]/);
        assert.ok(await fool.isVisible());
        assert.deepEqual(await rules(page).allTextContents(), standardRules);
        const cells=await rules(page).evaluateAll(items=>items.map(el=>el.getBoundingClientRect().toJSON()));
        assert.ok(cells.every((cell,i)=>i<3 || cell.top>cells[i-3].bottom), 'Rule rows have independent borders');
        assert.ok(cells.every((cell,i)=>i%3===0 || cell.left>cells[i-1].right), 'Rule columns are separated');
        const seer = button(dialog(page),'预言家 第1张');
        if (page === guest) {
            const face = seer.locator('.card-face');
            const neighbor = await cards(page).first().boundingBox();
            await seer.hover();
            await page.waitForFunction(el => {
                const style = getComputedStyle(el);
                return style.boxShadow !== 'none' && style.transform !== 'none' && new DOMMatrix(style.transform).m42 < 0;
            },await face.elementHandle());
            assert.deepEqual(await cards(page).first().boundingBox(),neighbor);
            await page.emulateMedia({reducedMotion:'reduce'});
            assert.deepEqual(await face.evaluate(el => [getComputedStyle(el).transform,getComputedStyle(el).boxShadow !== 'none']),['none',true]);
            const background = el => getComputedStyle(el).backgroundColor;
            assert.equal(await seer.evaluate(background),await button(dialog(page),'狼人 第1张').evaluate(background),
                'Reduced-motion hover should add only the card shadow');
        }
        await seer.scrollIntoViewIfNeeded();
        const scrollTop = () => dialog(page).locator('.deck-body').evaluate(el => el.scrollTop);
        const before = await scrollTop();
        if (page === spectator) await seer.tap();
        else await seer.press('Enter');
        const detail = page.getByRole('dialog',{name:'预言家',exact:true});
        await detail.locator('.stage-art').waitFor();
        const close=button(detail,'关闭角色详情');
        const hit=await close.boundingBox(), cross=await close.locator('svg').boundingBox();
        assert.ok(Math.abs(hit.x+hit.width/2-cross.x-cross.width/2)<1 && Math.abs(hit.y+hit.height/2-cross.y-cross.height/2)<1);
        await detail.getByText('CHARACTER',{exact:true}).waitFor();
        await page.keyboard.press('ArrowLeft');
        await page.keyboard.press('ArrowRight');
        assert.equal(await detail.locator('.navigator').count(),0);
        await detail.getByText(/预言家 · 第 1 张/).waitFor();
        assert.equal(await detail.getByTitle('初始阵营').innerText(),'好人阵营');
        assert.equal(await detail.locator('.ability').innerText(),roles.seer.summary);
        assert.equal(await detail.locator('dd').innerText(),skills.inspect_alignment.effect);
        assert.equal(await detail.locator('.reference-play').innerText(),roles.seer.play);
        assert.equal(await button(detail,'锁定这张牌').count(),page === host ? 1 : 0);
        if (page === spectator) await button(detail,'关闭角色详情').tap();
        else await page.keyboard.press('Escape');
        await detail.waitFor({state:'detached'});
        assert.ok(await seer.evaluate(el => el === document.activeElement));
        assert.equal(await scrollTop(),before);
        if (page === host) await dialog(host).screenshot({path:fileURLToPath(new URL('deck-standard.png',previews))});
        if (page !== spectator) {
            await page.keyboard.press('Escape');
            await dialog(page).waitFor({state:'detached'});
            assert.ok(await trigger.evaluate(el=>el===document.activeElement));
        }
    }
    assert.ok(await button(guest,'配牌与房规').isDisabled());
    await button(host,'配牌与房规').click();
    const settings = host.getByRole('dialog',{name:'配牌与房规',exact:true});
    await settings.getByLabel('板型',{exact:true}).waitFor();
    assert.equal(await settings.locator('.role-art, .deck-card').count(),0);
    await host.getByText('编辑角色张数',{exact:true}).click();
    const villagers = settings.getByRole('spinbutton',{name:'平民',exact:true});
    const explosion = settings.getByLabel('自爆吞警徽');
    assert.deepEqual(await explosion.locator('option').allTextContents(),['固定单爆','固定双爆']);
    await villagers.fill('3');
    assert.equal(await explosion.inputValue(),'double');
    await button(host,'应用配牌与房规').click();
    await dialog(spectator).getByText('自定义板 11 张',{exact:true}).waitFor();
    await dialog(spectator).getByText('自爆吞警徽 固定双爆',{exact:true}).waitFor();
    // The spectator can receive the broadcast before the host applies it to the editor.
    await host.waitForFunction(()=>document.querySelectorAll('.live-board .seat-wrap').length===11);
    await settings.locator('button[aria-busy="false"]').filter({hasText:'应用配牌与房规'}).waitFor();
    await villagers.fill('8');
    assert.equal(await explosion.inputValue(),'double');
    await host.getByLabel('女巫自救').selectOption('first_night_only');
    await explosion.selectOption('single');
    await settings.getByLabel('警长',{exact:true}).uncheck();
    assert.ok(await explosion.isDisabled());
    await settings.getByText(/^已配 16 张/).waitFor();
    await button(host,'应用配牌与房规').click();
    await dialog(spectator).getByText('自定义板 16 张',{exact:true}).waitFor();
    await host.waitForFunction(()=>document.querySelectorAll('.live-board .seat-wrap').length===16);
    await button(host,'关闭配置').click();
    await dialog(spectator).getByText('自爆吞警徽 固定单爆',{exact:true}).waitFor();
    await button(host,'配牌与房规').click();
    assert.ok(await explosion.isDisabled());
    assert.equal(await explosion.inputValue(),'single');
    await settings.getByLabel('警长',{exact:true}).check();
    assert.ok(await explosion.isEnabled());
    assert.equal(await explosion.inputValue(),'single');
    await button(host,'应用配牌与房规').click();
    await dialog(spectator).getByText('警长 开启',{exact:true}).waitFor();
    await button(host,'关闭配置').click();
    assert.equal(await cards(spectator).count(),16);
    assert.equal(await cards(spectator).filter({hasText:'平民'}).count(),8);
    await spectator.screenshot({path:fileURLToPath(new URL('deck-mobile.png',previews))});
    const scroll = dialog(spectator).locator('.deck-body');
    assert.ok(await scroll.evaluate(el=>el.scrollHeight>el.clientHeight && el.scrollWidth===el.clientWidth));
    await cards(spectator).last().scrollIntoViewIfNeeded();
    const lastCard = cards(spectator).last().getByRole('button');
    const offset = await scroll.evaluate(el => el.scrollTop);
    assert.ok(offset > 0);
    await lastCard.tap();
    await button(spectator,'关闭角色详情').tap();
    assert.ok(await lastCard.evaluate(el => el === document.activeElement));
    assert.equal(await scroll.evaluate(el => el.scrollTop),offset);
    await rules(spectator).last().scrollIntoViewIfNeeded();
    assert.ok(await scroll.evaluate(el=>el.scrollTop>0));
    assert.ok((await rules(spectator).allTextContents()).includes('女巫自救 仅首夜'));

    await configure(host,'six_player_open');
    const others = await Promise.all(Array.from({length:4},(_,i)=>player(context,origin,server.url,'发牌'+i)));
    await Promise.all(others.map(page=>enter(page,room)));
    await seatAndReady([host,guest,...others],6);
    await button(host,'开始发牌').click();
    await spectator.locator('.live-table[data-running="true"]').waitFor();
    for (const page of [host,guest,spectator]) {
        if (page !== spectator) await button(page,'配牌').click();
        await dialog(page).getByText('六人明牌场 6 张',{exact:true}).waitFor();
        assert.equal(await cards(page).filter({hasText:'狼人'}).count(),2);
        const labels = await rules(page).allTextContents();
        assert.ok(labels.includes('胜利条件 屠城'));
        assert.ok(labels.includes('自爆吞警徽 固定单爆'));
        await button(dialog(page),'狼人 第1张').click();
        assert.equal(await button(page,'锁定这张牌').count(),0);
        await button(page,'关闭角色详情').click();
    }
    await button(dialog(host),'关闭配牌').click();
    await button(host,'房间管理').click();
    host.once('dialog',d=>d.accept());
    await button(host,'中止本局').click();
    await spectator.locator('.live-table[data-running="false"]').waitFor();
    await configure(host,'standard');
    await dialog(spectator).getByText('标准场 12 张',{exact:true}).waitFor();
    assert.deepEqual(await rules(spectator).allTextContents(),standardRules);
    await button(dialog(spectator),'关闭配牌').click();
    assert.ok(await button(spectator,'配牌').evaluate(el=>el===document.activeElement));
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
    await button(host,'关闭提示').click();
    await host.getByText(/当前仍在房间/).waitFor({state:'detached'});
    await host.getByRole('link',{name:'大厅',exact:true}).click();
    await host.getByText(/当前仍在房间/).waitFor();
    assert.equal(new URL(host.url()).hash,'#/table');
    assert.equal(await host.locator('.main-nav [aria-current="page"]').innerText(),'牌桌');
    const roar = table.getByText(/听到了熊的咆哮/);
    for (let i=0; i<40; ++i) {
        const view = await readGameWindow(host);
        if (await roar.count()) break;
        await server.advance(view);
        await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,view.window);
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

test('room tools overlay the same table and chat signatures survive seat changes', {timeout:90000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t,{hasTouch:true});
    const name='春·鹿', host=await player(context,origin,server.url,name,{avatar:'Gemini', selectAsBot:true});
    const registeredId = BigInt((await host.locator('.player-identity small').innerText()).slice(4));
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
    await watch.click();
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

test('dark ballots announce the crow bonus without revealing the caster', {timeout:90000}, async t => {
    const server = await gameServer(t);
    const {context,origin} = await openReleaseBrowser(t);
    const host = await player(context,origin,server.url,'乌鸦房主');
    await button(host,'创建房间').click();
    await configure(host,'six_player_open');
    await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    await host.getByRole('spinbutton',{name:'平民',exact:true}).fill('1');
    await host.getByRole('spinbutton',{name:'乌鸦',exact:true}).fill('1');
    await host.getByLabel('公开票型').uncheck();
    await button(host,'应用配牌与房规').click();
    const table = host.locator('.live-table[data-preset="custom"]');
    await table.waitFor();
    await button(host,'关闭配置').click();
    const room = await table.getAttribute('data-room');
    const guests = await Promise.all(Array.from({length:5},(_,i)=>player(context,origin,server.url,'乌鸦席'+i)));
    await Promise.all(guests.map(p=>enter(p,room)));
    const seats = [host,...guests];
    await seatAndReady(seats,6);
    await button(host,'开始发牌').click();
    await host.locator('[data-step="bindings"]').waitFor();
    const roles = await Promise.all(seats.map(p=>p.locator('[data-hand]').getAttribute('data-hand')));
    const crow = seats[roles.indexOf('crow')], target = roles.indexOf('werewolf');
    await crow.locator('[data-target-seat="'+target+'"]').click();
    await crow.locator('[data-skill="crow_curse"] [data-accept]').click();
    await host.locator('[data-step="wolves"]').waitFor();
    const notice = p=>p.locator('.chat-history li.judge').filter({hasText:'乌鸦加票'});
    for (let i=0; i<24; ++i) {
        const view = await readGameWindow(host);
        if (await notice(host).count()) break;
        await server.advance(view);
        await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,view.window);
    }
    const bystander = seats[roles.indexOf('seer')];
    await openChat(bystander);
    await notice(bystander).waitFor();
    assert.equal((await notice(bystander).innerText()).replace(/^法官\s*/,'').trim(),'放逐 乌鸦加票：'+target+' 号席 增加 1 票');
    assert.equal(await bystander.locator('.chat-history li.judge').filter({hasText:'公开票型'}).count(),0);
});

test('awakened maiden privately inherits her departing idol and enters the pack', {timeout:90000}, async t => {
    const server = await gameServer(t);
    const {context,origin} = await openReleaseBrowser(t);
    const host = await player(context,origin,server.url,'继承房主');
    await button(host,'创建房间').click();
    await configure(host,'six_player_open');
    await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    await host.getByRole('spinbutton',{name:'平民',exact:true}).fill('1');
    await host.getByRole('spinbutton',{name:'觉醒孤独少女',exact:true}).fill('1');
    await button(host,'应用配牌与房规').click();
    const table = host.locator('.live-table[data-preset="custom"]');
    await table.waitFor();
    await button(host,'关闭配置').click();
    const room = await table.getAttribute('data-room');
    const guests = await Promise.all(Array.from({length:5},(_,i)=>player(context,origin,server.url,'继承席'+i)));
    await Promise.all(guests.map(p=>enter(p,room)));
    const seats = [host,...guests];
    await seatAndReady(seats,6);
    await button(host,'开始发牌').click();
    await host.locator('[data-step="idol"]').waitFor();
    const roles = await Promise.all(seats.map(p=>p.locator('[data-hand]').getAttribute('data-hand')));
    const girl = seats[roles.indexOf('awakened_lonely_maiden')];
    const wolf = roles.findIndex((r,i)=>r==='werewolf' && i!==0);
    await girl.locator('[data-target-seat="'+wolf+'"]').click();
    await girl.locator('[data-skill="choose_idol"] [data-accept]').click();
    await girl.locator('[data-step="wolves"]').waitFor();
    await button(seats[wolf],'房间管理').click();
    seats[wolf].once('dialog',d=>d.accept());
    await button(seats[wolf],'离开房间').click();
    await girl.locator('[data-hand="awakened_lonely_maiden"][data-faction="2"]').waitFor();
    await openChat(girl);
    await girl.locator('[data-chat-tab="faction"]').waitFor();
    const inherited = girl.getByText('查验所见身份　狼人',{exact:true});
    await inherited.waitFor({state:'attached'});
    assert.equal(await inherited.isVisible(),false);
    await girl.locator('.table-fold summary').click();
    await inherited.waitFor();
    const seer = seats[roles.indexOf('seer')];
    await seer.locator('.table-fold summary').click();
    assert.equal(await seer.getByText('查验所见身份　狼人',{exact:true}).count(),0);
    assert.equal(await seer.locator('[data-chat-tab="faction"]').count(),0);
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
    await button(host,'有新消息 ↓').click();
    const directory=new URL('../build/test-results/',import.meta.url); await mkdir(directory,{recursive:true});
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
    await knowledge.locator('.fold-body').press('Escape');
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
    await openChat(writer);
    await writer.locator('[data-chat-tab="faction"]').click();
    await writer.getByLabel('发言内容').fill('仅狼队可见');
    await button(writer,'发送发言').click();
    const faction=reader.locator('[data-chat-tab="faction"]');
    await reader.locator('[data-skill="wolf_attack"],.turn-card[data-action="use_skill"]').first().waitFor();
    await reader.waitForFunction(()=>document.querySelector('[data-chat-tab="faction"] .chat-unread')?.textContent==='1');
    assert.ok(await knowledge.evaluate(el=>el.open));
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
    observer.once('dialog',d=>d.accept()); await button(observer,'离开房间').click();
    await member.waitFor({state:'detached'});
    assert.equal(await line.locator('strong').innerText(),'玩家6');
    await host.locator('[data-chat-tab="main"]').click();
    const notices=host.locator('.chat-history .system');
    await notices.filter({hasText:'玩家6 离开了房间'}).waitFor();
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
    await sampleCourt(host,'.wing,.seat-wrap,.seat-wrap .member-more,.astrolabe,.player-dock',async()=>{
        await button(speaker,'结束发言').click();
        await host.locator('.orator:not([data-speaker="'+previousSpeaker+'"])').waitFor();
    });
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
    admin.once('dialog',d=>d.accept()); await button(admin,'强制踢出').click();
    await button(host,'管理成员 '+longName).waitFor({state:'detached'});
    await host.locator('[data-chat-tab="main"]').click();
    await notices.filter({hasText:longName+' 已被移出'}).waitFor();
    await spectator.click();
    await button(admin,'房间管理').click(); admin.once('dialog',d=>d.accept()); await button(admin,'中止本局').click();
    const result=host.locator('.assembly-tools [data-outcome="administrator_abort"]');
    assert.ok(await result.evaluate(el=>el.open));
    assert.equal(await result.locator('.role-art').count(),0);
    assert.equal(await host.locator('.final-fan').count(),0);
    assert.equal(await host.locator('.live-board :is(.judge-mark,.ballot-links)').count(),0);
    await result.getByText('管理员中止',{exact:true}).waitFor();
    assert.equal(await host.getByLabel('发言内容').inputValue(),'');
    assert.equal(await host.locator('.chat-history').getByText('仅观战席能阅读').count(),0);
    await layouts(host,'result');
    await host.setViewportSize({width:320,height:720});
    await result.locator('summary').press('Space');
    assert.equal(await result.evaluate(el=>el.open),false);
});

test('preset variants apply their rules, show their decks and deal the first night', {timeout:240000}, async t => {
    const server = await gameServer(t);
    const {context,origin} = await openReleaseBrowser(t);
    const imageErrors = [];
    context.on('response', r => { if (r.request().resourceType()==='image' && !r.ok()) imageErrors.push(r.url()); });
    context.on('requestfailed', r => { if (r.resourceType()==='image' && !r.failure()?.errorText.includes('ABORTED')) imageErrors.push(r.url()); });
    const {host,pages} = await createTable(context,origin,server.url,{}, {admin:true});
    const presets = [
        {key:'twelve_awakened_lonely_maiden', name:'觉醒孤独少女', step:'idol', sheriff:true, badge:'double', actor:'awakened_lonely_maiden', skill:'choose_idol',
            deck:{werewolf:4,villager:3,seer:1,witch:1,dream_weaver:1,hunter:1,awakened_lonely_maiden:1}},
        {key:'awakened_lonely_maiden', name:'10人觉醒孤独少女', step:'idol', sheriff:false, actor:'awakened_lonely_maiden', skill:'choose_idol',
            deck:{werewolf:3,villager:3,seer:1,witch:1,dream_weaver:1,awakened_lonely_maiden:1}},
        {key:'cursed_fox_crow', name:'咒狐乌鸦', step:'bindings', sheriff:true, actor:'crow', skill:'crow_curse',
            deck:{werewolf:2,wolf_king:1,villager:4,seer:1,witch:1,hunter:1,crow:1,cursed_fox:1}},
        {key:'ten_knight_white_wolf_king', name:'10人骑士白狼王', step:'wolves', sheriff:true, actor:'werewolf', skill:'wolf_attack',
            deck:{seer:1,witch:1,knight:1,fool:1,villager:3,werewolf:2,white_wolf_king:1}},
        {key:'ten_miracle_merchant', name:'10人奇迹商人', step:'grant', sheriff:false, actor:'miracle_merchant', skill:'grant_skill',
            deck:{seer:1,witch:1,miracle_merchant:1,villager:4,werewolf:2,wolf_king:1}},
    ];
    for (const {key,name,step,sheriff,badge='single',actor,skill,deck} of presets) {
        const expected = Object.entries(deck).flatMap(([role,copies]) => Array(copies).fill(role)).sort();
        const count = expected.length;
        await configure(host,key,true);
        await button(host,'配牌与房规').click();
        assert.equal(await host.getByLabel('公开票型').isChecked(),false,key);
        const select = host.getByLabel('板型',{exact:true});
        await select.selectOption(key);
        await host.locator('.rule-grid:not(:disabled)').waitFor();
        await host.getByText('已配 '+count+' 张',{exact:false}).waitFor();
        assert.equal(await host.getByLabel('警长',{exact:true}).isChecked(),sheriff,key);
        assert.equal(await host.getByLabel('自爆吞警徽').inputValue(),badge,key);
        assert.equal(await host.getByLabel('胜利条件').inputValue(),'eliminate_group',key);
        assert.ok(await host.getByLabel('公开票型').isChecked(),key);
        await button(host,'应用配牌与房规').click();
        await host.locator('.live-table[data-preset="'+key+'"]').waitFor();
        await button(host,'关闭配置').click();

        const guest = pages[0];
        await button(guest,'配牌').click();
        const view = guest.getByRole('dialog',{name:'配牌',exact:true});
        await view.getByText(name+' '+count+' 张',{exact:true}).waitFor();
        const labels = await view.getByRole('list',{name:'本局房规'}).getByRole('listitem').allTextContents();
        assert.ok(['胜利条件 屠边','警长 '+(sheriff?'开启':'关闭'),'自爆吞警徽 '+(badge==='double'?'固定双爆':'固定单爆'),'出局亮牌 关闭'].every(r=>labels.includes(r)),key);
        const visible = await view.locator('.card-name').allTextContents();
        assert.deepEqual(visible.sort(),expected.map(role=>roles[role].name).sort(),key);
        await button(guest,'关闭配牌').click();

        await seatAndReady(pages,count);
        await button(host,'开始发牌').click();
        await host.locator('[data-step="'+step+'"]').waitFor();
        const hands = await Promise.all(pages.slice(0,count).map(p=>p.locator('[data-hand]').getAttribute('data-hand')));
        assert.deepEqual([...hands].sort(),expected,key);
        const hand = pages[hands.indexOf(actor)].locator('[data-hand]');
        const ability = hand.locator('[data-ability="'+skill+'"]');
        assert.ok(await ability.isEnabled(),key);
        const glyph = ability.locator('use');
        assert.ok((await glyph.getAttribute('href')).endsWith('#'+skill),key);
        await pages[hands.indexOf(actor)].waitForFunction(id=>document.querySelector('[data-ability="'+id+'"] use')?.getBBox().width>0,skill);
        if (actor === 'awakened_lonely_maiden' || actor === 'crow') {
            const awakened = actor === 'awakened_lonely_maiden';
            assert.equal(await hand.locator('.awakening-mark').isVisible(), awakened, key);
            const portrait = hand.locator(`.role-art img[src*="/${awakened ? 'lonely_maiden' : 'crow'}-"]`);
            assert.ok(await portrait.evaluate(async img => {
                await img.decode();
                return img.naturalWidth > 0;
            }));
        }
        await button(host,'房间管理').click();
        host.once('dialog',d=>d.accept());
        await button(host,'中止本局').click();
        await host.locator('.live-table[data-running="false"]').waitFor();
    }
    assert.deepEqual(imageErrors,[]);
});

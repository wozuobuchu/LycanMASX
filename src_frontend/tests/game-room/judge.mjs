import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { gameServer, readGameWindow } from '../game-server.mjs';
import { openReleaseBrowser } from '../release-browser.mjs';
import { openChat, button, configure, enter, player, seatAndReady } from '../room-browser.mjs';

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
    const previews = new URL('../../build/test-results/',import.meta.url);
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
    const settled = new URL('../../build/test-results/',import.meta.url);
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
    const roar = table.locator('.phase-strip').getByText(/听到了熊的咆哮/);
    for (let i=0; i<40; ++i) {
        const view = await readGameWindow(host);
        if (await roar.count()) break;
        await server.advance(view);
        await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,view.window);
    }
    await roar.waitFor();
    for (const page of [host,pages[1]]) {
        await openChat(page);
        const announcement = page.locator('.chat-history li.judge').filter({hasText:/第 1 天.*听到了熊的咆哮/});
        await announcement.waitFor();
        assert.equal(await announcement.count(),1);
    }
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
    await button(seats[wolf],'离开房间').click(); await seats[wolf].locator('[data-confirm]').click();
    await girl.locator('[data-hand="awakened_lonely_maiden"][data-faction="2"]').waitFor();
    await openChat(girl);
    await girl.locator('[data-chat-tab="faction"]').waitFor();
    const inherited = girl.getByText('查验所见身份　狼人',{exact:true});
    await inherited.waitFor({state:'attached'});
    assert.equal(await inherited.isVisible(),false);
    await girl.locator('.table-fold summary').click();
    await inherited.waitFor();
    const log = girl.locator('.table-fold ol li');
    await log.filter({hasText:/为狼人，属于狼人阵营/}).waitFor();
    await log.filter({hasText:/继承崇拜目标.*觉醒孤独少女，属于狼人阵营/}).waitFor();
    await log.filter({hasText:'你获得了团队狼刀投票权'}).waitFor();
    const seer = seats[roles.indexOf('seer')];
    await seer.locator('.table-fold summary').click();
    assert.equal(await seer.getByText('查验所见身份　狼人',{exact:true}).count(),0);
    assert.equal(await seer.locator('.table-fold ol li').filter({hasText:/继承崇拜目标|获得了团队狼刀投票权/}).count(),0);
    assert.equal(await seer.locator('[data-chat-tab="faction"]').count(),0);
});

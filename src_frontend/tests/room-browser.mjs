import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const catalog = JSON.parse(readFileSync(new URL('../../docs/game-catalog.json', import.meta.url), 'utf8'));
export const tablePresets = Object.keys(catalog.presets);

export const button = (page, name) => page.getByRole('button', {name, exact:true});
// Compare paint-time geometry too: a transient scrollbar can disappear before the click resolves.
export async function sampleCourt(page, selector, action, tolerance=1) {
    await page.evaluate(selector => {
        const frames=[];
        const sample=()=>{
            frames.push([...document.querySelectorAll(selector)].flatMap(el=>{
                const {x,y,width,height}=el.getBoundingClientRect();
                return [x,y,width,height,el.clientWidth,el.clientHeight];
            }));
            id=requestAnimationFrame(sample);
        };
        let id;
        sample();
        window.finishCourtSample=()=>{cancelAnimationFrame(id);return frames;};
    },selector);
    await action();
    await page.waitForTimeout(265);
    const frames=await page.evaluate(()=>window.finishCourtSample());
    assert.ok(frames.length>1);
    for(const frame of frames) {
        assert.equal(frame.length,frames[0].length);
        frame.forEach((value,i)=>assert.ok(Math.abs(value-frames[0][i])<=tolerance,
            'layout moved: '+selector+' coordinate '+i+' '+frames[0][i]+' -> '+value));
    }
}

export async function openChat(page, pin = false) {
    const dialog = page.locator('.chat-column');
    if (!await dialog.isVisible()) await page.getByRole('button',{name:/^(展开|打开)聊天$/}).click();
    await dialog.waitFor();
    if (pin && await button(page,'固定聊天').getAttribute('aria-pressed')==='false') await button(page,'固定聊天').click();
}
export async function toggleCardLock(page, role, copy = 1) {
    await button(page,role + ' 第' + copy + '张').click();
    const detail = page.getByRole('dialog',{name:role,exact:true});
    const lock = button(detail,'锁定这张牌');
    const before = await lock.getAttribute('aria-pressed');
    await lock.click();
    assert.equal(await lock.getAttribute('aria-pressed'),before === 'true' ? 'false' : 'true');
    await button(detail,'关闭角色详情').click();
    await detail.waitFor({state:'detached'});
}
export async function player(context, origin, endpoint, name, options = {}) {
    const page = await context.newPage();
    await page.goto(origin);
    await button(page,'进入游戏').click();
    await page.getByLabel('游戏服务器').selectOption('custom');
    await page.getByLabel('服务器地址').fill(new URL(endpoint).hostname);
    await page.getByLabel('端口').fill(new URL(endpoint).port);
    await page.getByLabel('昵称').fill(name);
    const advanced = page.getByText('高级注册选项', {exact:true});
    const bot = page.getByLabel('注册为 Bot');
    const openAdvanced = options.admin || options.bot || options.selectAsBot;
    if (openAdvanced) {
        await advanced.click();
        if (options.admin) await page.getByLabel('注册为管理员').check();
        if (options.bot || options.selectAsBot) await bot.check();
    }
    if (options.avatar) {
        await page.getByRole('button', {name: /选择头像$/}).click();
        await button(page.getByRole('dialog', {name: '选择头像'}), options.avatar).click();
    }
    if (options.selectAsBot && !options.bot) await bot.uncheck();
    if (openAdvanced) await advanced.click();
    await button(page,'注册并进入大厅').click();
    await page.getByRole('heading',{name:'游戏大厅'}).waitFor();
    return page;
}
export async function enter(page, room) {
    await page.locator('[data-room-id="' + room + '"]').getByRole('button', {name:'进入房间'}).click();
    await page.locator('.live-table[data-room="' + room + '"]').waitFor();
}
export async function configure(host, preset, custom = false, sheriff = false) {
    const gear = button(host,'配牌与房规');
    if (!await host.getByLabel('板型',{exact:true}).isVisible()) await gear.click();
    const select = host.getByLabel('板型',{exact:true});
    await select.locator('option[value="' + preset + '"]').waitFor({state:'attached'});
    const apply = button(host,'应用配牌与房规');
    await select.selectOption(preset);
    await host.locator('.rule-grid:not(:disabled)').waitFor();
    if(sheriff && preset==='six_player_open') await host.getByText(/^已配 6 张/).waitFor();
    if (custom) {
        const check = host.getByLabel('公开票型');
        await check.uncheck();
    }
    if (sheriff) await host.getByLabel('警长',{exact:true}).check();
    await apply.click();
    await host.waitForFunction(({preset, custom}) => {
        const table = document.querySelector('.live-table');
        return table?.getAttribute('data-preset') === (custom ? 'custom' : preset);
    }, {preset,custom:custom || sheriff});
    await button(host,'关闭配置').click();
}
export async function seatAndReady(pages, count) {
    await Promise.all(pages.slice(0,count).map(async (page, i) => {
        const seat = page.locator('[data-sit="' + i + '"]');
        if (await seat.isVisible()) await seat.evaluate(el => el.click());
        const ready = button(page,'准备');
        if (!await button(page,'取消准备').isVisible()) await ready.evaluate(el => el.click());
        await button(page,'取消准备').waitFor();
    }));
}
/** Wait for each independent seat connection before comparing the public mirror with legal actions. */
export async function currentSpeaker(host, seats) {
    const phase=host.locator('.live-phase[data-phase="day_speech"]');
    const id=await phase.getAttribute('data-window');
    assert.ok(id);
    await Promise.all(seats.map(page=>page.waitForFunction(windowId=>
        document.querySelector('.live-phase[data-phase="day_speech"]')?.dataset.window===windowId,id)));
    const speaker=await phase.locator('.orator').getAttribute('data-speaker');
    assert.match(speaker,/^\d+$/);
    const number=Number(speaker);
    assert.ok(Number.isInteger(number) && seats[number]);
    const controls=await Promise.all(seats.map(page=>page.locator('[data-action="end_speech"]').count()));
    assert.deepEqual(controls,seats.map((_,i)=>Number(i===number)));
    return seats[number];
}
export async function createTable(context, origin, endpoint, playerOptions = {}, hostOptions = {}) {
    const host = await player(context, origin, endpoint, '观战房主', hostOptions);
    await button(host,'创建房间').click();
    const table = host.locator('.live-table');
    await table.waitFor();
    const room = await table.getAttribute('data-room');
    const pages = [];
    for (let i=0; i<12; i+=4) {
        const group = await Promise.all(Array.from({length:4}, (_,j) => player(context,origin,endpoint,'玩家'+(i+j),playerOptions)));
        await Promise.all(group.map(p => enter(p,room)));
        pages.push(...group);
    }
    await button(host,'配牌与房规').click();
    const options = host.getByLabel('板型',{exact:true}).locator('option:not([value=""])');
    try { await options.first().waitFor({state:'attached'}); }
    catch (error) { throw new Error('Room catalogue unavailable: ' + (await host.locator('main').innerText()).slice(-2500), {cause:error}); }
    const presets = await options.evaluateAll(nodes => nodes.map(n=>n.value));
    assert.deepEqual(presets, tablePresets);
    await button(host,'关闭配置').click();
    return {host,pages,room,presets};
}
/** Relay a browser's real connection to the fixture; tests can drop a specific frame at either boundary. */
export async function forwardSocket(page,address,server,beforeSend=async()=>{},beforeReceive=async()=>{}) {
    await page.routeWebSocket(address,route=>{
        const upstream=new WebSocket(server);
        let outbound=Promise.resolve(), inbound=Promise.resolve();
        upstream.onmessage=({data})=>{
            inbound=inbound.then(async()=>{ if (await beforeReceive(JSON.parse(data),route,upstream)!==false) route.send(data); });
        };
        upstream.onclose=()=>route.close();
        upstream.onerror=()=>route.close();
        route.onMessage(text=>{
            outbound=outbound.then(async()=>{
                if (await beforeSend(JSON.parse(String(text)),route,upstream)!==false && upstream.readyState===1) upstream.send(text);
            });
        });
        route.onClose(()=>upstream.close());
    });
}

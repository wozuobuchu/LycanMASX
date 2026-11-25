import assert from 'node:assert/strict';

export const button = (page, name) => page.getByRole('button', {name, exact:true});
export async function player(context, origin, endpoint, name, options = {}) {
    const page = await context.newPage();
    await page.goto(origin);
    await page.getByLabel('游戏服务器').selectOption('custom');
    await page.getByLabel('服务器地址').fill(new URL(endpoint).hostname);
    await page.getByLabel('端口').fill(new URL(endpoint).port);
    await page.getByLabel('昵称').fill(name);
    if (options.avatar !== undefined) await page.getByLabel('头像',{exact:true}).selectOption(String(options.avatar));
    if (options.admin) await page.getByLabel('注册为管理员').check();
    if (options.bot) await page.getByLabel('注册为 Bot').check();
    await button(page,'注册并进入大厅').click();
    await page.getByRole('heading',{name:'游戏大厅'}).waitFor();
    return page;
}
export async function enter(page, room) {
    await page.locator('[data-room-id="' + room + '"]').getByRole('button', {name:'进入房间'}).click();
    await page.locator('.live-table[data-room="' + room + '"]').waitFor();
}
export async function configure(host, preset, custom = false) {
    const gear = button(host,'配牌与房规');
    if (!await host.getByLabel('板型',{exact:true}).isVisible()) await gear.click();
    const select = host.getByLabel('板型',{exact:true});
    await select.locator('option[value="' + preset + '"]').waitFor({state:'attached'});
    const apply = button(host,'应用配牌与房规');
    await select.selectOption(preset);
    if (custom) {
        const check = host.getByLabel('公开票型');
        await check.uncheck();
    }
    await apply.click();
    await host.waitForFunction(({preset, custom}) => {
        const table = document.querySelector('.live-table');
        return table?.getAttribute('data-preset') === (custom ? 'custom' : preset);
    }, {preset,custom});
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
export async function createTable(context, origin, endpoint, playerOptions = {}) {
    const host = await player(context, origin, endpoint, '观战房主');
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
    assert.ok(presets.includes('six_player_open') && presets.includes('awakened_witch') && presets.length >= 27);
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

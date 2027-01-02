import assert from 'node:assert/strict';
import test from 'node:test';
import { gameServer, readGameWindow } from './game-server.mjs';
import { openReleaseBrowser } from './release-browser.mjs';
import { skipNight } from './fixtures/ai-dialogue.mjs';
import { providers } from '../src/ai/providers.ts';
import { button, enter, forwardSocket, player } from './room-browser.mjs';
import { addProfile, addSeat, botRow, holdDecisions, hostedRoom, mockDecisions, mockMove, openSeat, tab, watchRoom } from './hosted-room.mjs';

for (const width of [320,390,1440]) test('multi-select dispatch preserves seats, resumes partial preparation and stops on room change at '+width+'px', {timeout:90000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t,{viewport:{width,height:800}});
    const host=await hostedRoom(context,origin,server);
    const gates=new Map([2,7].map(n=>[n,{started:Promise.withResolvers(),release:Promise.withResolvers()}]));
    t.after(()=>gates.forEach(g=>g.release.resolve()));
    const actions=[], registered=[];
    await forwardSocket(host,server.url,server.url,async m=>{
        if(m.op==='register'){
            registered.push(m.display_name);
            const gate=gates.get(Number(m.display_name.slice(3)));
            if(gate){gate.started.resolve();await gate.release.promise;}
        }
        if(m.op==='join_room' || m.data?.action==='sit' || m.data?.action==='ready')actions.push(m.data?.action ?? m.op);
    });
    assert.equal(await tab(host,'房间调度').getAttribute('aria-selected'),'true');
    const editor=await context.newPage();
    await editor.goto(origin+'/#/lobby?panel=ai');
    assert.equal(await tab(editor,'AI 配置').getAttribute('aria-selected'),'true');
    await addProfile(editor,9,'deepseek','offline-saved',{remember:true});
    await editor.close();
    await button(host,'关闭侧栏').click();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await addProfile(host,1,'qwen','offline-qwen');
    await addProfile(host,2,'xiaomi','offline-xiaomi');
    for(let n=3;n<=6;n++)await addProfile(host,n,'deepseek','offline-batch');
    await tab(host,'房间调度').click();
    await host.getByRole('checkbox',{name:'全选'}).check();
    await button(host,'拉入当前房间').click();
    await gates.get(2).started.promise;
    await button(host,'关闭侧栏').click();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    assert.ok(await button(host,'拉入当前房间').isDisabled());
    gates.get(2).release.resolve();
    for(let n=1;n<=6;n++)await botRow(host,n).getByRole('status').filter({hasText:'观战'}).waitFor();
    assert.ok(await host.getByRole('checkbox',{name:'全选'}).isChecked());
    await botRow(host,9).getByRole('status').filter({hasText:'观战'}).waitFor();
    await botRow(host,9).getByRole('checkbox').uncheck();
    const selectAll=host.getByRole('checkbox',{name:'全选'});
    assert.equal(await selectAll.evaluate(el=>el.indeterminate && getComputedStyle(el,'::before').content!=='none'),true);
    assert.equal(await botRow(host,9).getByRole('checkbox').evaluate(el=>getComputedStyle(el).appearance),'none');
    const first=await openSeat(host,1);
    await first.getByLabel('游玩席位').selectOption('4');await button(first,'移到游玩席').click();
    await first.getByRole('status').filter({hasText:'4 号席'}).waitFor();
    await button(host,'入座并准备').click();
    for(const [n,seat] of [4,1,2,3,5].entries()){
        await botRow(host,n+1).getByRole('status').filter({hasText:new RegExp(seat+' 号席.*已准备')}).waitFor();
    }
    assert.equal(await first.getByRole('status').innerText(),'4 号席 已准备');
    const statusBox=await first.getByRole('status').boundingBox();
    const toggleBox=await button(first,'管理 AI-1').boundingBox();
    assert.ok(toggleBox.width>=44 && toggleBox.height>=44);
    assert.ok(statusBox.x+statusBox.width<=toggleBox.x || statusBox.y>=toggleBox.y+toggleBox.height,
        'seat controls must not cover the ready status');
    assert.equal(await first.locator('.description small').textContent(),'qwen3.8-flash 思考 关');
    const tableSeat = host.locator('.seat-body').filter({has:host.getByText('AI-1',{exact:true})});
    assert.match(await tableSeat.locator('.animal use').getAttribute('href'),/#qwen$/);
    const xiaomiSeat = host.locator('.seat-body').filter({has:host.getByText('AI-2',{exact:true})});
    assert.match(await xiaomiSeat.locator('.animal use').getAttribute('href'),/#xiaomi$/);
    await botRow(host,6).getByText('没有可用空席').waitFor();
    const summary = host.getByLabel('调度概况');
    await summary.locator('.metric').filter({hasText:'已准备 AI'}).getByText('5',{exact:true}).waitFor();
    assert.equal(await summary.locator('.metric').filter({hasText:'空余游玩席'}).locator('strong').innerText(),'0');
    assert.equal(actions.filter(a=>a==='sit').length,5);
    await button(first,'移到观战席').click();
    await first.getByRole('status').filter({hasText:'观战'}).waitFor();
    await first.getByRole('checkbox').uncheck();
    await button(host,'入座并准备').click();
    await botRow(host,6).getByRole('status').filter({hasText:/4 号席.*已准备/}).waitFor();
    assert.equal(actions.filter(a=>a==='sit').length,6);
    assert.equal(actions.filter(a=>a==='ready').length,6);

    assert.equal(actions.filter(a=>a==='join_room').length,7);

    const footer = await host.locator('.dispatcher footer').boundingBox();
    assert.ok(footer && footer.y >= 0 && footer.y + footer.height <= 800);
    for(const name of ['房间调度','AI 配置']){
        await tab(host,name).click();
        assert.ok(await host.locator('.panel-body').evaluate(el=>el.scrollWidth<=el.clientWidth));
    }
    await tab(host,'AI 配置').press('Home');
    assert.equal(await tab(host,'房间调度').getAttribute('aria-selected'),'true');
    for(const n of [7,8])await addProfile(host,n,'deepseek','offline-batch');
    await tab(host,'房间调度').click();
    const all=host.getByRole('checkbox',{name:'全选'});
    await all.check();await all.uncheck();
    for(const n of [7,8])await botRow(host,n).getByRole('checkbox').check();
    await button(host,'拉入当前房间').click();
    await gates.get(7).started.promise;
    await button(host,'关闭侧栏').click();
    await button(host,'房间管理').click();await button(host,'离开房间').click();
    await host.getByRole('heading',{name:'游戏大厅'}).waitFor();
    gates.get(7).release.resolve();
    await host.locator('#tool-rail').waitFor({state:'hidden'});
    await host.locator('#tool-handle').click();
    await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,8).getByText('已离开原房间，未继续调度').waitFor();
    assert.equal(actions.filter(a=>a==='join_room').length,7);
    assert.ok(!registered.includes('AI-8'));
});

test('phone landscape keeps each hosted seat and the batch actions reachable', async t=>{
    const server = await gameServer(t);
    const {context, origin} = await openReleaseBrowser(t, {viewport:{width:390,height:844}});
    const host = await hostedRoom(context,origin,server);
    for (let n=1; n<=4; n++) await addProfile(host,n,'deepseek','offline-landscape');
    await tab(host,'房间调度').click();
    const all = host.getByRole('checkbox',{name:'全选'});
    await all.check();
    await button(host,'拉入当前房间').click();
    await botRow(host,4).getByRole('status').filter({hasText:'观战'}).waitFor();
    await all.uncheck();

    for (const viewport of [{width:844,height:390}, {width:915,height:412}]) {
        await host.setViewportSize(viewport);
        const roster = host.getByRole('list',{name:'AI 名单'});
        assert.ok(await roster.evaluate(el=>el.clientHeight > 0), 'roster collapsed at '+viewport.width+'×'+viewport.height);
        for (let n=1; n<=4; n++) {
            const row = await openSeat(host,n);
            await row.getByLabel('游玩席位').selectOption(String(n));
            await button(row,'管理 AI-'+n).click();
        }
    }
    const last = botRow(host,4);
    await last.getByRole('checkbox').check();
    await button(host,'入座并准备').click();
    await last.getByRole('status').filter({hasText:'已准备'}).waitFor();
});

for (const outcome of ['lobby','seat','expired']) test('lost AI join receipt is checked once on reconnect · '+outcome,
    {timeout:30000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server);
    const joined=outcome==='seat';
    const login=Promise.withResolvers(), resume=Promise.withResolvers();
    t.after(()=>resume.resolve());
    let writes=0, logins=0;
    await forwardSocket(host,server.url,server.url, async (m,_route,upstream)=>{
        if(m.op==='join_room'){
            writes++;
            if(!joined && writes===1){upstream.close();return false;}
        }
        if(m.op==='reconnect'){
            logins++;login.resolve();await resume.promise;
            if(outcome==='expired'){
                _route.send(JSON.stringify({op:m.op,request_id:m.request_id,ok:false,error:'invalid_credentials'}));
                return false;
            }
        }
    }, (m,_route,upstream)=>{
        if(m.op==='join_room' && m.ok && writes===1){upstream.close();return false;}
    });
    await addProfile(host,1,'deepseek','offline-join');
    await tab(host,'房间调度').click();
    const row=botRow(host,1), join=button(host,'拉入当前房间');
    await row.getByRole('checkbox').check();
    await join.click();
    await host.locator('li[data-retrying=true]').waitFor();
    assert.ok(await join.isDisabled(),'the reconnect backoff still owns the original join');
    await login.promise;
    try {
        await row.locator('.state').filter({hasText:'正在连接'}).waitFor();
        assert.ok(await join.isDisabled());
        assert.equal(await row.getAttribute('data-hosted'),'true');
    } finally {resume.resolve();}
    if(joined){
        await button(row,'管理 AI-1').waitFor();
        await row.locator('.state').filter({hasText:'观战'}).waitFor();
        assert.ok(await join.isDisabled());
        assert.equal(await row.locator('.result').count(),0,'recovery clears the original disconnect notice');
        await button(host,'入座并准备').click();
        await row.locator('.state').filter({hasText:'1 号席 已准备'}).waitFor();
    }else{
        await row.locator('[role=status].result').waitFor();
        assert.ok(await join.isEnabled());
        assert.equal(await row.getAttribute('data-hosted'),'false');
        assert.equal(await button(row,'管理 AI-1').count(),0);
    }
    assert.equal(logins,1);
    assert.equal(writes,1);
    assert.equal(await host.evaluate(()=>Object.keys(sessionStorage).some(k=>k.startsWith('["lycan:room-request",'))),false);
    if(outcome==='expired'){
        await join.click();
        await row.locator('.state').filter({hasText:'观战'}).waitFor();
        assert.equal(writes,2,'only the explicit second join registers another identity');
        assert.equal(logins,1);
    }
});

test('copying a hosted profile keeps its original provider and key if another tab replaces it and kicks the seat',
    {timeout:45000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server);
    await addSeat(host,1,'deepseek','offline-original',{remember:true});
    await button(host,'关闭侧栏').click();
    const admin=await player(context,origin,server.url,'管理员',{admin:true});
    await enter(admin,await host.locator('.live-table').getAttribute('data-room'));
    await admin.locator('#tool-handle').click();await admin.locator('#tool-ai').click();
    await tab(admin,'AI 配置').click();
    await button(admin,'查看 AI-1').click();await button(admin,'编辑').click();
    await admin.getByLabel('AI 昵称').fill('AI-2');
    await admin.getByLabel('模型厂商').selectOption('openai');
    await admin.getByLabel('模型 API Key').fill('offline-replacement');
    await button(admin,'保存配置').click();
    await admin.getByText('已保存到本机',{exact:true}).waitFor();
    await button(admin,'关闭侧栏').click();

    // Reopen the library with the new saved revision hidden behind the live seat.
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await tab(host,'AI 配置').click();
    await button(host,'查看 AI-1').click();await button(host,'复制').click();
    await host.getByLabel('AI 昵称').fill('AI-copy');
    assert.equal(await host.getByLabel('模型 API Key').inputValue(),'');
    await button(admin,'管理成员 AI-1').click();
    await button(admin,'踢出').click();await admin.locator('[data-confirm]').click();
    await host.locator('.profile').filter({hasText:'AI-2'}).waitFor({state:'attached'});
    await button(host,'保存配置').click();
    await host.getByText('已保存到本机',{exact:true}).waitFor();

    // Inspect the committed copies on this isolated origin without probing either provider.
    const rows=await host.evaluate(()=>new Promise((resolve,reject)=>{
        const open=indexedDB.open('lycan-ai-profiles');
        open.onerror=()=>reject(open.error);
        open.onsuccess=()=>{
            const db=open.result, read=db.transaction('profiles').objectStore('profiles').getAll();
            read.onsuccess=()=>{db.close();resolve(read.result);};
            read.onerror=()=>{db.close();reject(read.error);};
        };
    }));
    assert.deepEqual(rows.map(p=>[p.nickname,p.provider,p.apiKey]).sort(),[
        ['AI-2','openai','offline-replacement'],['AI-copy','deepseek','offline-original'],
    ]);
});

test('an empty stored model diagnostic still requires explicit reactivation', {timeout:30000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server);
    await addProfile(host,1,'deepseek','offline-paused');
    const id=await button(host,'查看 AI-1').getAttribute('id');
    const key='lycan:model-error:'+id.slice('profile-'.length);
    await host.evaluate(key=>sessionStorage.setItem(key,''),key);
    await tab(host,'房间调度').click();
    const row=botRow(host,1);
    await row.getByRole('checkbox').check();
    await button(host,'拉入当前房间').click();
    const retry=button(row,'重试模型连接');
    await retry.waitFor();
    assert.equal(await row.getAttribute('data-blocked'),'model');
    await retry.click();
    await retry.waitFor({state:'detached'});
    assert.equal(await row.getAttribute('data-blocked'),null);
    assert.equal(await host.evaluate(key=>sessionStorage.getItem(key),key),null);
});

test('a seat waiting for private history does not serialize the other five signups',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const sync=Promise.withResolvers(), resume=Promise.withResolvers(), others=Promise.withResolvers(), done=Promise.withResolvers();
    t.after(()=>{sync.resolve();resume.resolve();});
    const seats=new Map(), pending=new Map(), accepted=[], calls=[], writes=[];
    let first, original;
    await forwardSocket(host,server.url,server.url,(m,_route,socket)=>{
        if(m.op==='register'){
            const seat=Number(m.display_name.slice(3));
            seats.set(socket,seat);
            if(seat===0)first=socket;
        }
        if(m.op==='reconnect')seats.set(socket,0);
        if(m.data?.action==='sheriff_candidacy'){
            writes.push([seats.get(socket),m.data.standing]);
            pending.set(socket,m.request_id);
        }
    },async (m,_route,socket)=>{
        // Hold the incoming replay so the proxy cannot hide a premature outbound signup.
        if(m.event==='sync_batch' && m.stream==='private' && socket!==first && seats.get(socket)===0){
            sync.resolve();
            await resume.promise;
        }
        if(m.ok && pending.has(socket) && pending.get(socket)===m.request_id){
            pending.delete(socket);
            accepted.push(seats.get(socket));
            if(accepted.length===5)others.resolve();
            if(accepted.length===6)done.resolve();
        }
    });
    await mockDecisions(context,async (view,route)=>{
        if(view.clock.phase!=='sheriff_signup')return skipNight(view) ?? mockMove(view);
        const seat=view.private.seat;
        if(seat===0 && !original){original=route.request();first.close();}
        calls.push(seat);
        await sync.promise;
        return {tool:'sheriff_candidacy',args:{standing:seat===0}};
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-history');
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    try {
        await others.promise;
        assert.deepEqual(accepted.toSorted(),[1,2,3,4,5]);
        assert.deepEqual(calls.toSorted(),[0,1,2,3,4,5]);
        const response=await original.response();
        assert.ok(response?.ok(),'the original model request must survive the socket disconnect');
        assert.equal(await response.finished(),null);
        assert.deepEqual(writes.toSorted(),[[1,false],[2,false],[3,false],[4,false],[5,false]]);
    } finally {resume.resolve();}
    await done.promise;
    assert.equal(accepted.at(-1),0);
    assert.deepEqual(writes.at(-1),[0,true]);
    assert.equal(writes.length,6);
    assert.equal(calls.length,6);
});

test('a reconnecting bot cannot leave a running game before its room state arrives', {timeout:60000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const held=Promise.withResolvers(), release=Promise.withResolvers();
    let transport, recovering=false, leaveRequests=0;
    t.after(()=>release.resolve());
    await forwardSocket(host,server.url,server.url,(m,_route,upstream)=>{
        if(m.op==='register' && m.display_name==='AI-5')transport=upstream;
        if(m.op==='leave_room')leaveRequests++;
    },async m=>{
        if(recovering && m.event==='private_snapshot' && m.current_game?.seat===5){
            held.resolve();
            await release.promise;
        }
    });
    await holdDecisions(host);
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-leave');
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    await host.locator('#tool-handle').click();
    await host.locator('#tool-ai').click();
    const row=await openSeat(host,5);
    const leave=button(host,'退出房间');
    await leave.waitFor();
    recovering=true;
    transport.close();
    await held.promise;
    try {
        await row.getByRole('status').filter({hasText:'正在同步席位'}).waitFor();
        assert.ok(await leave.isDisabled(),'the seat is rebound but its running state is still unknown');
    } finally { release.resolve(); }
    await row.getByRole('status').filter({hasText:'5 号席'}).waitFor();
    await leave.click();
    await button(host,'确认局中离房').waitFor();
    assert.equal(leaveRequests,0);
    await button(host,'确认局中离房').click();
    await host.getByText('已退出房间',{exact:true}).waitFor();
    assert.equal(leaveRequests,1);
});

test('a bot waits for restored history and permissions on cross-table recovery and same-page automatic reconnect', {timeout:90000}, async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const requests=[], decisions=[Promise.withResolvers(),Promise.withResolvers()], answer=Promise.withResolvers();
    t.after(()=>answer.resolve());
    await mockDecisions(context,async view=>{
        requests.push(view);
        decisions[requests.length-1]?.resolve(view);
        // Drop the connection with a real model call in flight and the seat's action still available.
        if(requests.length>1)return mockMove(view);
        await answer.promise;
        return {tool:'append_note',args:{text:'推理期间断线，保留本次回复'}};
    });
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await holdDecisions(host);
    for(let seat=0;seat<6;seat++){
        await addSeat(host,seat,'deepseek','offline-reconnect',{remember:seat===0});
    }
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    for(let i=0;i<30;i++){
        const view=await readGameWindow(host);
        if(view.phase==='sheriff_signup')break;
        await server.advance(view);
        await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,view.window);
    }
    await host.locator('.live-phase[data-phase="sheriff_signup"]').waitFor();
    const slots=await host.evaluate(()=>Object.entries(sessionStorage).filter(([key])=>key.startsWith('["lycan:bot",')));
    const other=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    // Drop just the AI recording lookups in this test database. Preserve its identity
    // and game binding so replay is exercised with the original authorized profile.
    await other.evaluate(async entries=>{
        const registrations=new Set();
        for (const [key,value] of entries) {
            registrations.add(JSON.parse(value).recordingKey);
            sessionStorage.setItem(key,value);
        }
        await new Promise((resolve,reject)=>{
            const request=indexedDB.open('lycan-game-recordings');
            request.onerror=()=>reject(request.error);
            request.onsuccess=()=>{
                const db=request.result, tx=db.transaction('recordings','readwrite');
                tx.oncomplete=()=>{db.close();resolve();};
                tx.onabort=()=>{db.close();reject(tx.error);};
                const cursor=tx.objectStore('recordings').openCursor();
                cursor.onsuccess=()=>{
                    const row=cursor.result;
                    if (!row) return;
                    if (registrations.has(row.key[1])) row.delete();
                    row.continue();
                };
            };
        });
    },slots);
    await botRow(other,0).getByRole('checkbox').check();
    const observer=await player(context,origin,server.url,'迟到观众');
    const observerId=await observer.evaluate(url=>sessionStorage.getItem('lycan:user:'+url),server.url);
    const room=await host.locator('.live-table').getAttribute('data-room');
    let transport;
    // The observer was opened last. Keep the active host's drawer out of background tab throttling.
    await other.bringToFront();
    for(const [attempt,decision] of decisions.entries()){
        const reconnect=Promise.withResolvers(), proceed=Promise.withResolvers();
        const sync=Promise.withResolvers(), deliver=Promise.withResolvers();
        const paired=Promise.withResolvers(), publish=Promise.withResolvers();
        let syncVersion, reconnectCount=0;
        t.after(()=>{proceed.resolve();deliver.resolve();publish.resolve();});
        await forwardSocket(other,server.url,server.url,async (m,_route,upstream)=>{
            if(m.op==='reconnect'){reconnectCount++;transport=upstream;reconnect.resolve();await proceed.promise;}
            if(m.op==='sync_events'){sync.resolve();await deliver.promise;}
        },async m=>{
            if(m.event==='sync_batch' && m.stream==='private')syncVersion=m.version;
            if(m.event==='private_snapshot' && m.version===syncVersion){paired.resolve();await publish.promise;}
        });
        if(attempt===0)await button(other,'拉入当前房间').click();
        else transport.close();
        await reconnect.promise;
        try {
            if(attempt===0){
                // Reopening the drawer creates a new form while the same seat is still joining.
                await button(other,'关闭侧栏').click();
                await other.locator('.manager').waitFor({state:'detached'});
                await other.locator('#tool-handle').click();await other.locator('#tool-ai').click();
                const join=button(other,'拉入当前房间');
                await join.waitFor();
                assert.ok(await join.isDisabled(),'a remounted drawer must still respect the ongoing join');
            }else {
                answer.resolve();
                await enter(observer,room);
            }
        } finally {proceed.resolve();}
        if(attempt===0){
            await botRow(other,0).getByText('已恢复到其他房间，请先退出').waitFor();
            assert.equal(await button(other,'在本房重新启用').count(),0);
            assert.deepEqual(requests,[]);
            await button(other,'关闭侧栏').click();
            await button(other,'房间管理').click();
            await button(other,'离开房间').click();
            await enter(other,room);
            await other.locator('#tool-handle').click(); await other.locator('#tool-ai').click();
        }
        for(const [received,release] of [[sync,deliver],[paired,publish]]){
            await received.promise;
            try {
                await new Promise(resolve=>setTimeout(resolve,350));
                assert.equal(requests.length,attempt,'no new request before both replay and its paired permissions arrive');
            } finally {release.resolve();}
        }
        if(attempt===0)await button(other,'在本房重新启用').click();
        const view=await decision.promise;
        assert.equal(reconnectCount,1,'the held reconnect runs once');
        assert.equal(view.private.seat,0);
        if(attempt===1)assert.equal(view.notes.filter(n=>n.text==='推理期间断线，保留本次回复').length,1);
        assert.ok(view.history.find(h=>h.source==='private').recent.some(e=>e.event==='card_dealt'));
        const publicLog=view.history.find(h=>h.source==='public');
        assert.equal(publicLog.recent.some(e=>e.event==='member_joined' && e.user_id===observerId),attempt===1);
    }
});

test('one browser hosts five isolated AI identities through the management drawer and plays to victory', {timeout:150000}, async t=>{
    const server=await gameServer(t);
    const {context,origin}=await openReleaseBrowser(t);
    const inputs=[], accepted=[];
    let firstDeal=true;
    const firstDealMarker='首局的判断依据';
    const seats=['deepseek','openai','qwen','xiaomi','deepseek'];
    const endpoints=new Map(Object.entries(providers).map(([id,p])=>[p.endpoint,id]));
    const decisions=new Set();
    let activeVotes=0, maxVotes=0;
    context.on('page',page=>page.on('websocket',socket=>{
        const sent=new Map();
        socket.on('framesent',({payload})=>{const m=JSON.parse(payload);if(m.data?.action) sent.set(m.request_id,m.data);});
        socket.on('framereceived',({payload})=>{const m=JSON.parse(payload);if(m.ok && sent.has(m.request_id)) accepted.push(sent.get(m.request_id));});
    }));
    await context.route(url=>endpoints.has(url.href),async route=>{
        const provider=endpoints.get(route.request().url());
        const payload=route.request().postDataJSON();
        let name='echo', args={value:'lycan-ready'};
        if ((payload.tools[0].function ?? payload.tools[0]).name!=='echo') {
            const content=(payload.messages ?? payload.input).find(m=>m.role==='user').content;
            const view=JSON.parse(typeof content==='string'?content:content.map(part=>part.text).join(''));
            assert.equal(provider,seats[view.private.seat-1]);
            decisions.add(provider);
            inputs.push(view);
            const call=mockMove(view);
            name=call.tool; args=call.args;
            const marker=firstDealMarker + view.private.seat;
            const offered=name=>payload.tools.some(t=>(t.function ?? t).name===name);
            if(firstDeal && !view.notes.length && offered('append_note')){
                name='append_note'; args={text:marker};
            } else if(firstDeal && view.notes[0]?.text===marker && offered('update_note')){
                name='update_note'; args={note_id:view.notes[0].id,text:marker+'已修正'};
            }
            if(name==='vote'){
                maxVotes=Math.max(maxVotes,++activeVotes);
                await new Promise(r=>setTimeout(r,140));activeVotes--;
            }
        }
        const fn={name,arguments:JSON.stringify(args)};
        const json=provider==='openai' ? {id:'resp_test',object:'response',status:'completed',created_at:1,model:payload.model,
            output:[{type:'function_call',id:'fc_one',call_id:'one',...fn}],usage:{input_tokens:8,output_tokens:6,total_tokens:14}} :
            {id:'test',model:payload.model,created:1,choices:[{index:0,finish_reason:'tool_calls',
                message:{role:'assistant',content:null,tool_calls:[{id:'one',type:'function',function:fn}]}}]};
        await route.fulfill({json}).catch(()=>{});
    });
    const host=await hostedRoom(context,origin,server);
    const uid=await host.evaluate(()=>sessionStorage.getItem('lycan:user:'+sessionStorage.getItem('lycan:server')));
    for(let i=1;i<=5;i++){
        await addSeat(host,i,seats[i-1],'mock-'+seats[i-1],{remember:i===1});
        if(i===1){
            const identity=()=>host.evaluate(()=>Object.entries(sessionStorage).find(([key])=>key.startsWith('["lycan:bot",'))?.[1]);
            const before=JSON.parse(await identity());
            await tab(host,'AI 配置').click(); await button(host,'查看 AI-1').click();
            await button(host,'测试联通').click(); await host.getByText('echo 工具与参数验证通过 HTTP 200').waitFor();
            await tab(host,'房间调度').click();
            await openSeat(host,i);
            await button(host,'移到观战席').click();
            await host.getByLabel('游玩席位').selectOption('1');
            await button(host,'移到游玩席').click(); await button(host,'准备参赛').click();
            await button(host,'退出房间').click(); await host.getByText('已退出房间',{exact:true}).waitFor();
            await button(host,'拉入当前房间').click(); await openSeat(host,i); await host.getByLabel('游玩席位').selectOption('1');
            const after=JSON.parse(await identity());
            assert.equal(after.user_id,before.user_id);assert.equal(after.recordingKey,before.recordingKey);
            await button(host,'移到游玩席').click(); await button(host,'准备参赛').click();
        }
    }
    const identities=await host.evaluate(()=>Object.keys(sessionStorage).filter(k=>k.startsWith('["lycan:bot",')).map(k=>JSON.parse(sessionStorage.getItem(k)).user_id));
    assert.equal(new Set(identities).size,5);assert.ok(!identities.includes(uid));
    // Removing the saved profile on another tab must not hide the controls for a running seat.
    const editor=await context.newPage();
    await editor.goto(origin+'/#/lobby?panel=ai');
    await button(editor,'查看 AI-1').click();
    await button(editor,'删除').click(); await editor.locator('[data-confirm]').click();
    await button(editor,'查看 AI-1').waitFor({state:'detached'});
    await editor.close();
    await button(host,'关闭侧栏').click();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await openSeat(host,1);
    assert.ok(await button(botRow(host,1),'退出房间').isEnabled());
    await button(host,'关闭侧栏').click(); await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    for(let step=0;step<150 && !await host.locator('[data-outcome]').count();step++){
        const view=await readGameWindow(host);
        await new Promise(r=>setTimeout(r,500));
        if(view && await host.locator('.live-phase').getAttribute('data-window',{timeout:400}).catch(()=>null)===view.window) await server.advance(view);
    }
    assert.equal(await host.locator('[data-outcome]').getAttribute('data-outcome'),'victory');
    assert.equal(new Set(inputs.map(v=>v.private.seat)).size,5);
    assert.deepEqual(decisions,new Set(seats));
    assert.ok(maxVotes>=2,'overlapping model ballots');
    assert.ok(accepted.some(a=>a.action==='game_chat') && accepted.some(a=>a.action==='use_skill') && accepted.some(a=>a.action==='vote'));
    for(const view of inputs){
        const chats=view.history.flatMap(h=>h.recent).filter(e=>e.event==='chat' && e.channel==='faction');
        if(view.private.role!=='werewolf')assert.equal(chats.length,0);
        for(const entry of view.private.knowledge) {
            if(entry.kind==='skill_choice') assert.ok(view.private.skills.some(s=>s.skill_instance_id===entry.skill_instance_id && s.skill===entry.skill));
            else if(entry.kind==='decision_choice') {
                assert.equal(view.private.role,'hunter');
                assert.equal(entry.phase,'death_skill');
                assert.equal(entry.skill,'shoot');
                assert.ok(['reject','timeout'].includes(entry.choice));
                assert.deepEqual(entry.targets,[]);
                assert.ok(view.private.skills.some(s=>s.skill_instance_id===entry.skill_instance_id && s.skill==='shoot'));
            } else assert.ok(view.private.role==='seer' && !('kind' in entry) && 'faction' in entry);
        }
        assert.ok(seats.every(provider=>!JSON.stringify(view).includes('mock-'+provider)));
    }
    assert.ok(inputs.some(v=>v.notes.some(note=>note.text.endsWith('已修正'))));
    assert.ok(inputs.every(v=>v.notes.every(note=>note.text.startsWith(firstDealMarker+v.private.seat))));
    assert.ok(accepted.every(a=>!JSON.stringify(a).includes(firstDealMarker)));
    const previousGame=await host.locator('.live-table').getAttribute('data-game');
    // Public player messages may have opened the right-hand sheet above the result.
    if(await button(host,'收起聊天').isVisible()) await button(host,'收起聊天').click();
    await host.locator('[data-outcome][open] summary').click();
    assert.equal(await host.locator('[data-outcome]').evaluate(el=>el.open),false);
    await button(host,'准备').click();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await host.getByRole('checkbox',{name:'全选'}).check();
    await button(host,'入座并准备').click();
    for(let n=1;n<=5;n++)await botRow(host,n).getByRole('status').filter({hasText:'已准备'}).waitFor();
    await button(host,'关闭侧栏').click();
    const previousInputs=inputs.length;
    firstDeal=false;
    await button(host,'开始发牌').click();
    await host.waitForFunction(game=>document.querySelector('.live-table')?.dataset.game!==game,previousGame);
    for(let i=0;i<150 && inputs.length===previousInputs;i++)await new Promise(r=>setTimeout(r,80));
    const nextInputs=inputs.slice(previousInputs);
    assert.ok(nextInputs.length);
    assert.deepEqual(nextInputs[0].notes,[]);
    assert.ok(nextInputs.every(v=>!JSON.stringify(v).includes(firstDealMarker)));
});

test('rehosting missing or changed profiles uses the original seats and automatic actions only',{timeout:90000},async t=>{
    const server=await gameServer(t);
    const {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context),requests=[];
    await mockDecisions(context,view=>{requests.push(view.private.seat);return mockMove(view);});
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await holdDecisions(host);
    for (let i=0;i<6;i++) await addSeat(host,i,'deepseek','offline-only',{remember:i===0 || i===2});
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    for(let i=0;i<30;i++){
        const view=await readGameWindow(host);
        if (view.phase==='sheriff_signup') break;
        await server.advance(view);
        await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,view.window);
    }
    await host.locator('.live-phase[data-phase="sheriff_signup"]').waitFor();
    await host.locator('#tool-handle').click();
    await host.locator('#tool-ai').click();
    await tab(host,'AI 配置').click();
    await button(host,'查看 AI-2').click();
    assert.equal(await host.locator('[data-language=ai]').count(),0);
    assert.equal(await button(host,'编辑').isDisabled(),true);
    const editor=await context.newPage();
    await editor.goto(origin+'/#/login?panel=ai');
    await button(editor,'查看 AI-0').click();
    await button(editor,'删除').click();
    await editor.locator('[data-confirm]').click();
    await button(editor,'查看 AI-0').waitFor({state:'detached'});
    await button(editor,'查看 AI-2').click();
    await button(editor,'编辑').click();
    await editor.locator('[data-language=ai]').click();
    await editor.getByRole('menuitemradio').last().click();
    await editor.getByLabel('模型 API Key').fill('another-fake-key');
    await button(editor,'保存配置').click();
    await editor.getByText('已保存到本机',{exact:true}).waitFor();
    await editor.close();
    await host.reload();
    await host.locator('.live-phase[data-phase="sheriff_signup"]').waitFor();
    await tab(host,'房间调度').click();
    // One deleted, one tab-only, and one changed in the other tab.
    for (const i of [0,1,2]) await botRow(host,i).getByRole('checkbox').check();
    await button(host,'拉入当前房间').click();
    const signups=()=>trace.accepted.filter(a=>a.phase==='sheriff_signup' && a.action==='sheriff_candidacy');
    for(let i=0;i<200 && signups().length<3;i++) await new Promise(resolve=>setTimeout(resolve,50));
    assert.deepEqual(signups().map(a=>a.seat).sort(),[0,1,2]);
    assert.ok(signups().every(a=>a.standing===false));
    assert.deepEqual(requests,[]);
});

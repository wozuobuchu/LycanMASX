import assert from 'node:assert/strict';
import test from 'node:test';
import {gameServer} from '../game-server.mjs';
import {openReleaseBrowser} from '../release-browser.mjs';
import {button,forwardSocket} from '../room-browser.mjs';
import {addSeat,botRow,openSeat,hostedRoom,mockDecisions,mockMove,tab,watchRoom} from '../hosted-room.mjs';
import {forwardWithReceipts,waitForDecision,delay,move,lastRecall,skipNight} from '../fixtures/ai-dialogue.mjs';

test('a wolf with no remaining skill completes a batched pass locally before the next snapshot',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const peers=Promise.withResolvers();
    t.after(()=>peers.resolve());
    let actor, window, socket;
    const hands=new Map(), writes=[];
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && m.current_game)hands.set(seat,route);
        if(route===socket && ['private_snapshot','room_snapshot','calibration','page','event_batch'].includes(m.event))return false;
    },(m,route)=>{
        if(window && m.data?.window_id===window && route===hands.get(actor)){
            if(m.data.action==='use_skill')socket=route;
            writes.push(m.data.action);
        }
    });
    await mockDecisions(context,async v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(attack && actor===undefined){
            actor=v.private.seat;window=v.clock.window;
            assert.equal(v.options.filter(a=>a.action==='use_skill').length,1);
            assert.ok(v.options.some(a=>a.tool==='pass'));
            return [{tool:'pass',args:{}},move(attack,{targets:[attack.candidates[0]]})];
        }
        if(actor!==undefined)await peers.promise;
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-last-skill-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>Object.keys(sessionStorage).filter(key=>key.startsWith('lycan:host:batch:'))
        .map(key=>JSON.parse(sessionStorage.getItem(key))).some(f=>f.steps?.length===2 &&
            f.steps[0].tool.startsWith('use_skill_') && f.steps[0].state==='success' &&
            f.steps[1].tool==='pass' && f.steps[1].state==='success' && f.steps[1].detail.includes('无需提交')));
    assert.deepEqual(writes,['use_skill']);
    assert.equal(accepted.filter(a=>a.seat===actor && a.window_id===window && a.action==='use_skill').length,1);
});

test('a wolf can replace an accepted night target that leaves during the same window',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context);
    const hold=Promise.withResolvers();
    let recalled;
    t.after(()=>hold.resolve());
    await mockDecisions(context,async view=>{
        const attack=view.options.find(a=>a.skill==='wolf_attack');
        if(!attack)return mockMove(view);
        if(view.private.seat>Math.min(...view.private.mutual_wolves)){
            await hold.promise;
            const recall=view.options.find(a=>a.action==='recall');
            if(recall && !view.recallPage)return move(recall,{query:'窗口'+view.clock.window});
            recalled=lastRecall(view)?.snapshots;
            assert.equal('recalledSnapshots' in view,false);
        }
        const target=attack.candidates.find(n=>n!==view.private.seat && !view.private.mutual_wolves.includes(n));
        return move(attack,{targets:[target]});
    });
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-departure-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await host.locator('.live-phase').waitFor();
    const attacks=()=>trace.accepted.filter(a=>a.skill==='wolf_attack');
    for(let i=0;i<160 && !attacks().length;i++)await delay(100);
    const [first]=attacks();
    assert.ok(first,'one wolf attacked while its teammate was still thinking');
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await openSeat(host,first.targets[0]);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    await host.getByText('已退出房间',{exact:true}).waitFor();
    for(let i=0;i<120 && attacks().length<2;i++)await delay(60);
    const [,replacement]=attacks();
    assert.ok(replacement,'the server reopened the original skill after the target left');
    assert.deepEqual([replacement.seat,replacement.window_id,replacement.skill_instance_id],
        [first.seat,first.window_id,first.skill_instance_id]);
    assert.notDeepEqual(replacement.targets,first.targets);
    // A receipt at the sender can precede the teammate's snapshot containing the replacement ballot.
    await host.waitForFunction(async ({window_id,seat,targets})=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        try {
            const rows=await new Promise(ok=>{const r=db.transaction('snapshots').objectStore('snapshots').getAll();r.onsuccess=()=>ok(r.result);});
            return rows.some(({room,self})=>room.window_id===window_id && self.current_game?.seat!==seat &&
                self.current_game?.wolf_attack_votes?.some(v=>v.seat===seat && v.target===targets[0]));
        } finally { db.close(); }
    },replacement);
    hold.resolve();
    for(let i=0;i<120 && !recalled;i++)await delay(60);
    assert.ok(recalled?.some(frame=>frame.wolfVotes?.some(v=>v.seat===first.seat && v.target===first.targets[0])),
        'the teammate can recall the original private ballot after the target has left');
    assert.ok(recalled.some(frame=>frame.wolfVotes?.some(v=>v.seat===first.seat && v.target===replacement.targets[0])));
    assert.deepEqual(trace.rejected,[]);
});

test('a rejected replay of a lost wolf attack releases the seat after the target leaves',{timeout:45000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const replay=Promise.withResolvers(), departed=Promise.withResolvers(), writes=[];
    t.after(()=>departed.resolve());
    let actor,target,windowId,rejection,replacement;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(seat!==actor)return;
        if(m.request_id && m.request_id===writes[1]?.request_id)rejection=m.error;
        if(m.event==='private_snapshot' && m.window_id===windowId &&
            m.actions.some(a=>a.skill==='wolf_attack' && !a.candidates.includes(target)))departed.resolve();
    },async m=>{
        if(m.data?.action!=='use_skill' || m.data.window_id!==windowId)return;
        writes.push(m);
        if(writes.length===1)return false;
        if(writes.length===2){
            replay.resolve();
            await departed.promise;
        }
    });
    await mockDecisions(context,v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(!attack)return skipNight(v) ?? mockMove(v);
        actor??=v.private.seat;
        if(v.private.seat!==actor)return;
        windowId=v.clock.window;
        const choice=attack.candidates.find(n=>n!==actor && !v.private.mutual_wolves.includes(n));
        if(target===undefined)target=choice;
        else replacement=v;
        return move(attack,{targets:[choice]});
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-lost-skill-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await replay.promise;
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await openSeat(host,target);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    const attack=()=>accepted.find(a=>a.seat===actor && a.window_id===windowId && a.action==='use_skill');
    for(let i=0;i<150 && !attack();i++)await delay(40);
    assert.deepEqual(writes[0].data,writes[1].data);
    assert.equal(rejection,'invalid_target');
    assert.ok(attack(),'the missing first receipt must not block another attack');
    assert.ok(BigInt(attack().sequence)>BigInt(writes[0].data.sequence));
    assert.notDeepEqual(attack().targets,[target]);
    assert.equal(replacement.batchesRemaining.use_skill,2);
    assert.match(replacement.feedback.steps[0].nextAction,/原选择已失效/);
});

test('rehosting a wolf whose original attack receipt was lost submits a new legal target',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const first=Promise.withResolvers(),reopened=Promise.withResolvers(),replacement=Promise.withResolvers();
    const sockets=new Map(),writes=[];
    let actor,target,windowId,oldSocket,firstId,secondId;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(route!==sockets.get(actor) || m.data?.action!=='use_skill' || m.data.window_id!==windowId)return;
        writes.push(m.data);
        if(!oldSocket){oldSocket=route;firstId=m.request_id;}
        else secondId=m.request_id;
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)sockets.set(m.current_game.seat,route);
        if(route===oldSocket){
            if(m.ok && m.request_id===firstId){first.resolve();return false;}
            if(m.event==='private_snapshot' && m.window_id===windowId && m.current_game?.last_sequence===writes[0].sequence &&
                m.actions.some(a=>a.skill==='wolf_attack' && !a.candidates.includes(target)))reopened.resolve();
            if(m.event)return false;
        } else if(route===sockets.get(actor) && m.ok && m.request_id===secondId)replacement.resolve();
    });
    await mockDecisions(context,v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(!attack)return skipNight(v) ?? mockMove(v);
        if(actor===undefined){
            actor=v.private.seat;windowId=v.clock.window;
            target=attack.candidates.find(n=>n!==actor && !v.private.mutual_wolves.includes(n));
        }
        if(v.private.seat!==actor)return; // The packmate keeps the original window open.
        if(attack.candidates.includes(target))return [
            {tool:'append_note',args:{text:'复核投刀'}},move(attack,{targets:[target]}),{tool:'pass',args:{}},
        ];
        assert.equal(v.notes.filter(n=>n.text==='复核投刀').length,1);
        assert.deepEqual(v.feedback.steps.map(s=>[s.tool,s.state]),[
            ['append_note','success'],[attack.tool,'unconfirmed'],['pass','skipped'],
        ]);
        assert.match(v.feedback.steps[1].nextAction,/原选择已失效/);
        return move(attack,{targets:[attack.candidates[0]]});
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-reopen-rehost-'+n,{remember:true});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await first.promise;
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await openSeat(host,target);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();await reopened.promise;
    await button(host,'关闭侧栏').click();await host.reload();
    await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,actor).getByRole('checkbox').check();await button(host,'拉入当前房间').click();await replacement.promise;
    assert.equal(writes.length,2);
    assert.equal(writes[1].skill_instance_id,writes[0].skill_instance_id);
    assert.notDeepEqual(writes[1].targets,writes[0].targets);
    assert.ok(BigInt(writes[1].sequence)>BigInt(writes[0].sequence));
});

test('a rehosted witch can pass when her unconfirmed antidote disappears with the only wounded seat',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await button(host,'关闭侧栏').click();await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    for(const [role,count] of Object.entries({狼人:2,平民:2,女巫:2,预言家:0,猎人:0,愚者:0}))
        await host.getByRole('spinbutton',{name:role,exact:true}).fill(String(count));
    await button(host,'应用配牌与房规').click();await host.locator('[data-preset="custom"]').waitFor();
    await button(host,'关闭配置').click();await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    const roles=new Map(), seats=new Map(), writes=[];
    const applied=Promise.withResolvers(), retired=Promise.withResolvers(), passed=Promise.withResolvers();
    let actor,target,windowId,original,originalId,passId;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(windowId===undefined || m.data?.window_id!==windowId || seats.get(route)!==actor)return;
        writes.push(m.data);
        if(m.data.action==='use_skill'){original=route;originalId=m.request_id;}
        if(m.data.action==='pass')passId=m.request_id;
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game){
            seats.set(route,m.current_game.seat);roles.set(m.current_game.seat,m.current_game.role);
        }
        if(route===original){
            if(m.ok && m.request_id===originalId){applied.resolve();return false;}
            if(m.event==='private_snapshot' && m.window_id===windowId && m.current_game.last_sequence===writes[0].sequence &&
                !m.current_game.submitted.length && m.actions.some(a=>a.skill==='poison') && !m.actions.some(a=>a.skill==='antidote'))
                retired.resolve();
            if(m.event)return false;
        }else if(passId!==undefined && seats.get(route)===actor && m.ok && m.request_id===passId)passed.resolve();
    });
    await mockDecisions(context,async v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(attack){
            for(let i=0;i<150 && roles.size<6;i++)await delay(20);
            target??=[...roles].find(([,role])=>role==='villager')[0];
            return move(attack,{targets:[target]});
        }
        const antidote=v.options.find(a=>a.skill==='antidote');
        if(antidote){
            if(actor!==undefined)return; // The second witch keeps this window open.
            actor=v.private.seat;windowId=v.clock.window;
            return move(antidote,{targets:[target]});
        }
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-antidote-'+n,{remember:true});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await applied.promise;
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await openSeat(host,target);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();await retired.promise;
    await button(host,'关闭侧栏').click();await host.reload();
    await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,actor).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    await passed.promise;
    assert.deepEqual(writes.map(a=>a.action),['use_skill','pass']);
    assert.ok(BigInt(writes[1].sequence)>BigInt(writes[0].sequence));
});

test('a rehosted seat records an interrupted signup in its original window and starts with a fresh budget',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const pending=Promise.withResolvers(), next=Promise.withResolvers(), seats=new Map(), writes=[];
    let wolf,signup,speaker,rehoused=false,calls=0;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot')seats.set(route,seat);
        if(m.event==='room_snapshot' && m.current_game?.phase==='sheriff_speech')speaker=m.current_game.speaker;
    },(m,route)=>{
        if(m.data?.action==='sheriff_candidacy' && seats.get(route)===wolf){
            writes.push(m.data);pending.resolve();return false;
        }
    });
    await mockDecisions(context,v=>{
        if(v.options.some(a=>a.skill==='wolf_attack'))wolf??=v.private.seat;
        if(rehoused && v.private.seat===wolf){next.resolve(v);return;}
        if(rehoused && v.clock.phase==='sheriff_speech' && v.private.seat===v.public.speaker)
            return v.batchesRemaining.speak===2 ? {tool:'speak',args:{text:'我先发言。'}} : undefined;
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==wolf)return {tool:'sheriff_candidacy',args:{standing:true}};
        signup=v.clock.window;
        if(++calls<3)return {tool:'sheriff_candidacy',args:{standing:'invalid'}};
        return [{tool:'append_note',args:{text:'跨窗核对报名回执'}},{tool:'sheriff_candidacy',args:{standing:true}},
            {tool:'sheriff_candidacy',args:{standing:false}}];
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-cross-window-'+n,{remember:true});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await pending.promise;
    for(let n=0;n<100 && accepted.filter(a=>a.window_id===signup && a.action==='sheriff_candidacy').length<5;n++)await delay(40);
    await host.reload();await host.locator('.live-phase[data-window="'+signup+'"]').waitFor();
    await server.advanceCurrent(host,signup);await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor();
    rehoused=true;
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,wolf).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    const recorded=await waitForDecision(host,{window:signup,seat:wolf,kind:'restored'});
    await botRow(host,wolf).getByRole('checkbox').uncheck();await botRow(host,speaker).getByRole('checkbox').check();
    await button(host,'拉入当前房间').click();
    const v=await next.promise, previous=v.feedback.previousBatch;
    assert.equal(previous.window,signup);
    assert.notEqual(v.clock.window,signup);
    assert.deepEqual(previous.steps.map(s=>[s.tool,s.state]),[
        ['append_note','success'],['sheriff_candidacy','expired'],['sheriff_candidacy','expired']]);
    assert.equal(previous.steps[1].detail,'stale_window');
    assert.equal(writes.length,1);
    assert.deepEqual(recorded.steps,previous.steps);
    assert.equal(recorded.failures,2);
    assert.equal(v.batchesRemaining.notes,2);
    assert.equal(v.notes.filter(n=>n.text==='跨窗核对报名回执').length,1);
    const budgets=await host.evaluate(({win,id})=>Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:requests:') &&
        JSON.parse(k.slice('lycan:host:requests:'.length))[2]===id).map(k=>JSON.parse(sessionStorage[k])).filter(s=>s.window===win),
        {win:v.clock.window,id:v.roster.find(p=>p.seat===wolf).user_id});
    assert.deepEqual(budgets.map(s=>[s.count,s.failures]),[[1,0]]);
});

for(const [previousFailures,mismatched] of [[0,false],[2,false],[0,true]]) test('a rehosted voter accounts for a rejected replay after '+
    previousFailures+' failed rounds'+(mismatched?' with a mismatched ballot step':''),{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const seats=new Map(), writes=[], views=[];
    const pending=Promise.withResolvers(), accepted=Promise.withResolvers();
    let rehost=false,windowId,finalId;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(m.data?.action!=='vote' || seats.get(route)!==0)return;
        writes.push(m.data);
        if(!rehost){windowId=m.data.window_id;pending.resolve();return false;}
        if(writes.length===2 && !mismatched){
            route.send(JSON.stringify({op:m.op,request_id:m.request_id,ok:false,error:'invalid_target'}));return false;
        }
        finalId=m.request_id;
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)seats.set(route,m.current_game.seat);
        if(seats.get(route)===0 && m.ok && m.request_id===finalId && finalId!==undefined)accepted.resolve();
    });
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:[1,2].includes(v.private.seat)}};
        if(v.clock.phase==='sheriff_speech')return {tool:v.public.speaker===v.private.seat?'end_speak':'wait',args:{}};
        if(v.clock.phase!=='sheriff_vote')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==0)return;
        views.push(v);
        if(rehost)return {tool:'vote',args:{target:2}};
        if(views.length<=previousFailures)return {tool:'vote',args:{target:-1}};
        return [{tool:'vote',args:{target:1}},{tool:'append_note',args:{text:'重点核对一号'}},{tool:'vote',args:{target:2}}];
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-restored-vote-'+n,{remember:n===0});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await pending.promise;
    if(mismatched)await host.evaluate(win=>{
        for(const [key,value] of Object.entries(sessionStorage)){
            if(!key.startsWith('lycan:host:requests:') && !key.startsWith('["lycan:pending"'))continue;
            const row=JSON.parse(value);
            if(row.window!==win)continue;
            if(row.pendingBatch?.remaining?.[0]?.tool==='vote'){
                row.pendingBatch.remaining[0].args={target:2};
            }else if(row.action?.action==='vote')row.step.batchId='unrelated';
            else continue;
            sessionStorage.setItem(key,JSON.stringify(row));
        }
    },windowId);
    rehost=true;await host.reload();await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,0).getByRole('checkbox').check();await button(host,'拉入当前房间').click();await accepted.promise;
    if(!mismatched)assert.deepEqual(writes[1],writes[0]);
    assert.deepEqual(writes.map(a=>a.target),mismatched?[1,2]:[1,1,previousFailures===2?null:2]);
    assert.ok(BigInt(writes.at(-1).sequence)>BigInt(writes[0].sequence));
    assert.equal(views.length,previousFailures===2?3:2);
    const feedback=previousFailures===0 ? views[1].feedback : await host.waitForFunction(win=>
        Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:batch:')).map(k=>JSON.parse(sessionStorage[k]))
            .find(f=>f.window===win && f.automatic && f.steps?.some(s=>s.tool==='vote' && s.state==='success'))?.modelBeforeAutomatic,
        windowId).then(value=>value.jsonValue());
    assert.equal(feedback.window,windowId);
    assert.deepEqual(feedback.steps.map(s=>[s.index,s.tool,s.state]),[
        [1,'append_note','success'],[0,'vote',mismatched?'unconfirmed':'failed'],[2,'vote','skipped'],
    ]);
    const failed=feedback.steps[1];
    assert.deepEqual(failed.args,{target:mismatched?2:1});
    if(mismatched)assert.equal(failed.commandId,undefined);
    else assert.match(failed.detail,/invalid_target.*target=1/);
});

test('a seer can pass again when a previously submitted inspection reopens',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await button(host,'关闭侧栏').click();await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    for(const [name,count] of Object.entries({狼人:2,平民:1,预言家:2,奇迹商人:1,猎人:0,愚者:0,女巫:0}))
        await host.getByRole('spinbutton',{name,exact:true}).fill(String(count));
    await button(host,'应用配牌与房规').click();await host.locator('[data-preset="custom"]').waitFor();
    await button(host,'关闭配置').click();await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    let seer, merchant, window, reopened;
    await mockDecisions(context,async v=>{
        const grant=v.options.find(a=>a.skill==='grant_skill');
        if(grant){
            for(let n=0;n<150 && trace.roles.size<6;n++)await delay(20);
            assert.equal(trace.roles.size,6);
            seer=[...trace.roles].find(([,role])=>role==='seer')[0];merchant=v.private.seat;
            return move(grant,{targets:[seer],selected_skill:'inspect_alignment'});
        }
        const inspections=v.options.filter(a=>a.skill==='inspect_alignment');
        if(inspections.length){
            if(v.private.seat!==seer)return; // Keep the inspection window open for the departure.
            if(!window){
                assert.equal(inspections.length,2);
                window=v.clock.window;
                return [move(inspections[0],{targets:[merchant]}),{tool:'pass',args:{}}];
            }
            if(!inspections[0].candidates.includes(merchant))reopened=v;
            return {tool:'pass',args:{}};
        }
        // The two wolves pass. Do not add a chat-only follow-up racing the close of their window.
        if(v.clock.step==='wolves')return skipNight(v);
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-reopened-pass-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const writes=()=>trace.accepted.filter(a=>a.seat===seer && a.window_id===window);
    for(let n=0;n<200 && !writes().some(a=>a.action==='pass');n++)await delay(50);
    assert.deepEqual(writes().map(a=>a.action),['use_skill','pass']);
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await openSeat(host,merchant);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    for(let n=0;n<160 && writes().length<3;n++)await delay(50);
    assert.ok(reopened?.options.some(a=>a.tool==='pass'));
    assert.deepEqual(writes().map(a=>a.action),['use_skill','pass','pass']);
    assert.deepEqual(trace.rejected,[]);
});

test('an automatic voter acts before its confirmed signup receipt arrives',{timeout:45000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const confirmed=Promise.withResolvers();
    t.after(()=>confirmed.resolve());
    let seatRoute, signupId, heldReceipt, voteWindow;
    const refreshes=[];
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===0){
            seatRoute=route;
            if(m.current_game?.submitted.some(a=>a.action==='sheriff_candidacy' && a.standing===false))confirmed.resolve();
            if(m.actions.some(a=>a.action==='vote'))voteWindow=m.window_id;
        }
        if(route===seatRoute && m.ok && m.request_id===signupId){heldReceipt=m;return false;}
    },(m,route)=>{
        if(route!==seatRoute)return;
        if(m.data?.action==='sheriff_candidacy')signupId=m.request_id;
        if(heldReceipt && m.op==='room_snapshot')refreshes.push(m.request_id);
    });
    await mockDecisions(context,async(v,route)=>{
        if(v.clock.phase==='sheriff_signup'){
            if(v.private.seat===0){
                await route.fulfill({status:401,json:{error:{message:'offline'}}});return;
            }
            if(v.private.seat===5)await confirmed.promise;
            return {tool:'sheriff_candidacy',args:{standing:v.private.seat===2 || v.private.seat===3}};
        }
        if(v.clock.phase==='sheriff_speech' && v.public.speaker===v.private.seat)return {tool:'end_speak',args:{}};
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-delayed-signup-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const votes=()=>accepted.filter(a=>a.seat===0 && a.action==='vote' && a.window_id===voteWindow);
    for(let i=0;i<300 && !votes().length;i++)await delay(50);
    assert.ok(heldReceipt && voteWindow);
    assert.deepEqual(votes().map(a=>a.target),[null]);
    assert.deepEqual(refreshes,[],'a confirmed signup must release the queue before transport timeout and verification');
    assert.deepEqual(accepted.filter(a=>a.seat===0 && a.action==='sheriff_candidacy').map(a=>a.standing),[false]);
    seatRoute.send(JSON.stringify(heldReceipt));
});

for(const fault of ['authentication','parameters','module']) test('rate limit, delayed seats and '+fault+' recovery after automatic defaults',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), calls=new Set();
    const slow=Promise.withResolvers(), first=Promise.withResolvers(), voteGate=Promise.withResolvers();
    t.after(()=>{slow.resolve();first.resolve();voteGate.resolve();});
    let limited=false,invalid=false,window, badRequests=0;
    const repaired=[];
    await mockDecisions(context,async(v,route)=>{
        if(v.private.seat===5 && await route.request().headerValue('authorization')==='Bearer offline-corrected')
            repaired.push(v.clock.window);
        if(v.clock.phase==='sheriff_vote' && v.private.seat===1)await voteGate.promise;
        const signup=v.options.find(a=>a.action==='sheriff_candidacy');
        if(v.clock.phase!=='sheriff_signup' || !signup)return skipNight(v) ?? mockMove(v);
        window=v.clock.window;calls.add(v.private.seat);
        if(v.private.seat===1)await slow.promise;
        if(v.private.seat===0)await first.promise;
        if(v.private.seat===3 && !invalid){invalid=true;return move(signup,{standing:'out-of-range'});}
        if(v.private.seat===4 && !limited){
            limited=true;
            await route.fulfill({status:429,headers:{'Retry-After':'1'},json:{error:{message:'offline limit'}}}).catch(()=>{});
            return;
        }
        if(v.private.seat===5 && await route.request().headerValue('authorization')!=='Bearer offline-corrected'){
            badRequests++;
            const status=fault==='authentication' ? 401 : badRequests===1 ? 400 : 422;
            await route.fulfill({status,json:{error:{message:'offline model configuration failure'}}});
            return;
        }
        return move(signup,{standing:true});
    });
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    if(fault==='module')await host.evaluate(()=>{
        const send=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(message.kind==='decision' && message.apiKey==='offline-fault-5' &&
                JSON.parse(message.observation).clock.phase==='sheriff_signup'){
                queueMicrotask(()=>this.onerror?.(new Event('error')));
                return;
            }
            return send.call(this,message,...args);
        };
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-fault-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await host.locator('.live-phase').waitFor();
    // Let the bots finish the night before measuring signup recovery.
    await host.locator('.live-phase[data-phase="sheriff_signup"]').waitFor({timeout:45000});
    const accepted=seat=>trace.accepted.some(a=>a.seat===seat && a.window_id===window && a.action==='sheriff_candidacy');
    for(let i=0;i<180 && !(limited && calls.has(0) && calls.has(1) && accepted(2) && accepted(3) && accepted(4));i++)await delay(45);
    assert.ok(limited && invalid && calls.has(0) && calls.has(1) && accepted(2) && accepted(3) && accepted(4),
        JSON.stringify({limited,calls:[...calls],window,signups:trace.accepted.filter(a=>a.phase==='sheriff_signup')}));
    assert.equal(accepted(0),false);
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await button(botRow(host,5),'重试模型连接').waitFor();
    assert.equal(badRequests,fault==='module'?0:fault==='authentication'?1:2);
    if(fault==='module'){
        const timing=await host.waitForFunction(async windowId=>{
            const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
            try {
                const rows=await new Promise(ok=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);});
                const e=rows.find(e=>e.seat===5 && e.window===windowId && e.result?.ok===false);
                return e && {queuedMs:e.queuedMs,elapsedMs:e.elapsedMs};
            } finally { db.close(); }
        },window);
        const {queuedMs,elapsedMs}=await timing.jsonValue();await timing.dispose();
        assert.ok(Number.isFinite(queuedMs) && queuedMs===elapsedMs,'pre-dispatch failures accrue only queue time');
    }
    for(let i=0;i<100 && !accepted(5);i++)await delay(40);
    assert.deepEqual(trace.accepted.filter(a=>a.seat===5 && a.window_id===window && a.action==='sheriff_candidacy').map(a=>a.standing),[false]);
    first.resolve();
    for(let i=0;i<80 && !accepted(0);i++)await delay(40);
    assert.ok(accepted(0),'delayed first request can submit after a later one');
    await server.advanceCurrent(host,window);
    await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,window);
    slow.resolve();
    if(fault==='authentication'){
        for(let i=0;i<240 && !trace.accepted.some(a=>a.seat===5 && a.phase==='sheriff_vote' && a.action==='vote');i++)await delay(50);
        assert.ok(trace.accepted.some(a=>a.seat===5 && a.phase==='sheriff_vote' && a.action==='vote' && a.target===null));
    }
    await button(botRow(host,5),'编辑配置').click();
    await host.getByLabel('模型 API Key').fill('offline-corrected');
    await button(host,'保存配置').click();
    await host.getByText('已添加到本页',{exact:true}).waitFor();
    await tab(host,'房间调度').click();
    await button(botRow(host,5),'重试模型连接').click();
    voteGate.resolve();
    for(let i=0;i<240 && !repaired.length;i++)await delay(50);
    assert.ok(repaired.length && !repaired.includes(window),'the corrected model handles a later pending action');
    assert.ok(![...trace.accepted,...trace.rejected].some(a=>a.seat===1 && a.window_id===window && a.action==='sheriff_candidacy'),'Late response never produced a game write');
    assert.ok(!trace.rejected.some(a=>a.seat===3 && a.action==='sheriff_candidacy'),'Malformed standing was corrected locally');
});

for(const expired of [false,true]) test('a reconnected voter corrects a definitively rejected replay '+
    (expired?'after its old deadline':'before its old deadline'),{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const seats=new Map(), hands=new Map(), attempts=[], accepted=[];
    let voter, window, finalRequest, oldSocket, oldDeadline, replayedAt, retryDetail;
    await forwardSocket(host,server.url,server.url,(m,route,upstream)=>{
        if(m.data?.action!=='vote')return;
        const seat=seats.get(route);
        if(seat!==voter)return;
        window??=m.data.window_id;
        if(m.data.window_id!==window)return;
        attempts.push(m.data);
        if(attempts.length===1){upstream.close();return false;}
        if(attempts.length===2){
            replayedAt=Date.now();
            route.send(JSON.stringify({op:m.op,request_id:m.request_id,ok:false,error:'invalid_target'}));
            return false;
        }
        finalRequest=m.request_id;
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game){
            seats.set(route,m.current_game.seat);hands.set(m.current_game.seat,{route,hand:m});
        }
        if(route===oldSocket && m.window_id===window && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:Math.max(0,oldDeadline-Date.now())}));return false;
        }
        if(m.ok && m.request_id===finalRequest && seats.get(route)===voter)accepted.push(m);
    });
    await mockDecisions(context,async v=>{
        const vote=v.options.find(a=>a.action==='vote');
        if(vote && voter===undefined){
            voter=v.private.seat;
            if(expired){
                const {route,hand}=hands.get(voter);
                // Reconnect backoff exceeds this connection's remaining half second.
                oldSocket=route;oldDeadline=Date.now()+500;window=v.clock.window;
                route.send(JSON.stringify({...hand,event:'calibration',remaining_ms:500}));
                await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
            }
        }
        if(vote){
            const retry=v.private.seat===voter && attempts.length>=2;
            if(retry && v.clock.window===window)retryDetail=v.feedback.steps?.find(s=>s.tool==='vote' && s.state==='failed')?.detail;
            return move(vote,{target:vote.candidates.filter(n=>n!==null)[retry ? 1 : 0]});
        }
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-voter-'+n);
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="sheriff_vote"]').waitFor({timeout:45000});
    for(let n=0;n<160 && !accepted.length;n++)await delay(50);
    assert.equal(attempts.length,3,'the seat must receive a fresh choice after the reconnect replay is rejected');
    if(expired)assert.ok(replayedAt>=oldDeadline);
    assert.deepEqual(attempts[1],attempts[0],'automatic verification replays the original command once');
    assert.ok(retryDetail?.includes('invalid_target') && retryDetail.includes('target='+attempts[1].target),retryDetail);
    assert.ok(BigInt(attempts[2].sequence)>BigInt(attempts[1].sequence));
    assert.notEqual(attempts[2].target,attempts[1].target);
    assert.equal(accepted.length,1);
});

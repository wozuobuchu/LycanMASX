import assert from 'node:assert/strict';
import test from 'node:test';
import {gameServer} from '../game-server.mjs';
import {LISTEN_COOLDOWN_MS} from '../../src/ai/budget.ts';
import {openReleaseBrowser} from '../release-browser.mjs';
import {button} from '../room-browser.mjs';
import {addSeat,botRow,hostedRoom,mockDecisions,mockMove,tab} from '../hosted-room.mjs';
import {forwardWithReceipts,waitForDecision,delay,raw,skipNight} from '../fixtures/ai-dialogue.mjs';

test('a listening candidate can recall immediately but stops at seven seconds while a speaker retries a Worker startup timeout',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.clock.install();
    await host.evaluate(()=>{
        const post=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(message.kind==='decision' && !window.stalledSpeaker){
                const v=JSON.parse(message.observation);
                if(v.clock.phase==='sheriff_speech' && v.private.seat===v.public.speaker && v.batchesRemaining.speak===1){
                    window.stalledSpeaker={seat:v.private.seat,window:v.clock.window};
                    return;
                }
            }
            return post.call(this,message,...args);
        };
    });
    const sockets=new Map(), speakerViews=[], listenerViews=[], latestClock=new Map();
    let shortRoute, firstWindow, listener;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)sockets.set(m.current_game.seat,{route,hand:m});
        if(['room_snapshot','calibration'].includes(m.event) &&
            (!latestClock.has(route) || BigInt(m.version)>BigInt(latestClock.get(route).version)))latestClock.set(route,m);
        if(route===shortRoute && m.window_id===firstWindow && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:7000}));return false;
        }
    });
    await mockDecisions(context,async v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<2}};
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        firstWindow??=v.clock.window;
        if(v.clock.window!==firstWindow)return mockMove(v);
        if(v.public.speaker===v.private.seat){
            speakerViews.push(v);
            if(speakerViews.length===1)return {tool:'speak',args:{text:'请下一位候选人核对我的发言。'}};
            return {tool:'end_speak',args:{}};
        }
        if(v.options.some(a=>a.tool==='sheriff_candidacy')){
            listener=v.private.seat;
            listenerViews.push(v);
            if(listenerViews.length===1)return {tool:'recall',args:{query:'警选'}};
            if(listenerViews.length===2){
                const {route,hand}=sockets.get(listener);
                shortRoute=route;
                // An intervening timing-only update supersedes the private snapshot's clock.
                const latest=latestClock.get(route);
                assert.equal(hand.window_id,firstWindow);
                const version=latest?.window_id===firstWindow && BigInt(latest.version)>BigInt(hand.version) ? latest.version : hand.version;
                route.send(JSON.stringify({event:'calibration',room_id:hand.room_id,game_id:hand.game_id,
                    window_id:firstWindow,private_stream_id:hand.private_stream_id,version,remaining_ms:7000}));
                await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
                return {tool:'recall',args:{query:'窗口'+firstWindow}};
            }
            // A provider requiring a tool would otherwise select a real board action here.
            return v.options.some(a=>a.tool==='wait')?{tool:'wait',args:{}}:{tool:'sheriff_candidacy',args:{standing:false}};
        }
        return mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-passive-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>!!window.stalledSpeaker);
    for(let i=0;i<200 && listenerViews.length<2;i++)await delay(40);
    assert.equal(listenerViews.length,2);
    const followUp=listenerViews[1];
    assert.ok(followUp.recallPage && followUp.clock.remainingMs>8000);
    assert.ok(followUp.options.some(a=>a.tool==='wait'));
    await host.waitForFunction(({win,id})=>Object.entries(sessionStorage).some(([key,value])=>{
        if(!key.startsWith('lycan:host:requests:') || JSON.parse(key.slice('lycan:host:requests:'.length))[2]!==id)return false;
        const saved=JSON.parse(value);
        return saved.window===win && saved.recalled?.query==='窗口'+win && !saved.pendingBatch;
    }),{win:firstWindow,id:sockets.get(listener).hand.user_id});
    await host.clock.fastForward(61000);
    for(let i=0;i<200 && !accepted.some(a=>a.window_id===firstWindow && a.action==='end_speech');i++)await delay(40);
    assert.equal(listenerViews.length,2,'a reserved third request must not start below eight seconds');
    assert.equal(speakerViews.length,2,'only the first speech and the replacement Worker reached the provider');
    assert.equal(speakerViews[1].feedback.detail,'请求超时');
    assert.ok(accepted.some(a=>a.window_id===firstWindow && a.action==='end_speech'));
    assert.ok(!accepted.some(a=>a.window_id===firstWindow && a.seat===listener));
    for(let i=0;i<200 && !accepted.some(a=>a.seat===listener && a.action==='end_speech');i++)await delay(40);
    assert.ok(accepted.some(a=>a.seat===listener && a.window_id!==firstWindow && a.action==='end_speech'));
});

test('a handoff preserves the listening charge when fetch beats its acknowledgement and refunds an unstarted Worker',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.clock.install();
    const sockets=new Map();
    let shortened;
    await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && m.current_game)sockets.set(seat,{route,hand:m});
        if(shortened?.route===route && m.window_id===shortened.hand.window_id && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:7000}));return false;
        }
    });
    await host.evaluate(()=>{
        const send=Worker.prototype.postMessage;
        let pendingGrant;
        Worker.prototype.postMessage=function(message,...args){
            if(this===pendingGrant && message.dispatch){window.grantHeld=true;return;}
            if(message.kind==='decision'){
                const v=JSON.parse(message.observation);
                if(v.clock.phase==='sheriff_speech' && v.private.seat!==v.public.speaker){
                    const {order,index}=v.public.speech;
                    if(v.private.seat===order[2] && index===0){
                        const receive=this.onmessage;
                        this.onmessage=e=>{
                            if(e.data.dispatched){window.ackHeld=true;return;}
                            receive.call(this,e);
                        };
                    }
                    if(v.private.seat===order[3] && (index===0 || !window.retryHeld)){
                        if(index===0)window.startHeld=true;else window.retryHeld=true;
                        return;
                    }
                    if(v.private.seat===order[4] && index===0)pendingGrant=this;
                }
            }
            return send.call(this,message,...args);
        };
    });
    const handoff=Promise.withResolvers(), paid=[], retried=[], recalibrated=[];
    t.after(()=>handoff.resolve());
    await mockDecisions(context,async v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:true}};
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        const {order,index}=v.public.speech;
        if(v.private.seat===v.public.speaker){
            if(index!==0)return;
            if(v.batchesRemaining.speak===2)return {tool:'speak',args:{text:'这轮只说一句。'}};
            await handoff.promise;return {tool:'end_speak',args:{}};
        }
        if(v.private.seat===order[2]){paid.push(v);return;}
        if(v.private.seat===order[3])retried.push(v);
        if(v.private.seat===order[4])recalibrated.push(v);
        return {tool:'wait',args:{}};
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-ack-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>window.ackHeld && window.startHeld && window.grantHeld);
    for(let i=0;i<100 && !paid.length;i++)await delay(30);
    assert.equal(paid.length,1);
    // The grant is still in transit. The Worker must reject it and refund the pending line.
    shortened=sockets.get(paid[0].public.speech.order[4]);
    const {route,hand}=shortened;
    route.send(JSON.stringify({...hand,event:'calibration',remaining_ms:7000}));
    await host.waitForFunction(id=>Object.entries(sessionStorage).some(([key,value])=>{
        if(!key.startsWith('lycan:host:requests:') || JSON.parse(key.slice('lycan:host:requests:'.length))[2]!==id)return false;
        const state=JSON.parse(value);
        return state.count===0 && state.listening?.pending && state.listening.lastSent===undefined;
    }),hand.user_id);
    handoff.resolve();
    await host.waitForFunction(()=>window.retryHeld);
    for(let i=0;i<100 && !recalibrated.length;i++)await delay(40);
    assert.equal(recalibrated.length,1,await host.evaluate(id=>Object.entries(sessionStorage).find(([key])=>
        key.startsWith('lycan:host:requests:') && JSON.parse(key.slice('lycan:host:requests:'.length))[2]===id)?.[1],hand.user_id));
    await waitForDecision(host,{window:recalibrated[0].clock.window,seat:recalibrated[0].private.seat,tool:'wait',state:'success'});
    await host.clock.fastForward(61000);
    for(let i=0;i<100 && !retried.length;i++)await delay(40);
    assert.equal(paid.length,1,'a lost acknowledgement cannot resubmit the same line');
    assert.equal(retried.length,1,'an unsent line survives handoff and a startup timeout');
    assert.equal(retried[0].feedback.detail,'请求超时');
    assert.deepEqual(recalibrated.map(v=>v.clock.window),[retried[0].clock.window]);
    await waitForDecision(host,{window:retried[0].clock.window,seat:retried[0].private.seat,tool:'wait',state:'success'});
    const budgets=await host.evaluate(win=>Object.entries(sessionStorage).filter(([k])=>k.startsWith('lycan:host:requests:'))
        .map(([k,v])=>[JSON.parse(k.slice('lycan:host:requests:'.length))[2],JSON.parse(v)]).filter(([,v])=>v.window===win),
        retried[0].clock.window);
    for(const v of [paid[0],retried[0]]){
        const id=v.roster.find(p=>p.seat===v.private.seat).user_id;
        const state=budgets.find(([user])=>user===id)[1].listening;
        assert.ok(state.lastSent && !state.pending);
    }
});

test('a listening candidate retries a partial failure but respects wait after an expired note and failed recall',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const waiting=Promise.withResolvers(), views=[];
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return [
            {tool:'append_note',args:{text:'核对竞选'}},{tool:'sheriff_candidacy',args:{standing:v.private.seat<2}},
        ];
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        if(v.public.speaker===v.private.seat){
            if(v.batchesRemaining.speak===2)return {tool:'speak',args:{text:'请旁听者核对竞选情况。'}};
            return;
        }
        if(!v.options.some(a=>a.tool==='sheriff_candidacy'))return {tool:'wait',args:{}};
        views.push(v);
        if(views.length===1)return [
            {tool:'append_note',args:{text:'仍在旁听'}},{tool:'recall',args:{query:'更早'}},
        ];
        if(views.length===2)return {tool:'sheriff_candidacy',args:{standing:'invalid'}};
        if(views.length===3){
            waiting.resolve(v);
            const note_id=v.notes[0].id;
            return [{tool:'wait',args:{}},{tool:'update_note',args:{note_id,text:'已核对'}},
                {tool:'delete_note',args:{note_id}},{tool:'recall',args:{query:'更早'}}];
        }
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-expired-listener-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const v=await waiting.promise;
    assert.deepEqual(views[1].feedback.steps.map(s=>[s.tool,s.state]),[['append_note','success'],['recall','failed']]);
    assert.equal(views[1].batchesRemaining.recall,2);
    const mixed=await waitForDecision(host,{seat:v.private.seat,window:v.clock.window,tool:'append_note',state:'success'});
    assert.deepEqual([mixed.priorFailures,mixed.failures],[0,0]);
    const record=await waitForDecision(host,{seat:v.private.seat,window:v.clock.window,tool:'delete_note',state:'expired'});
    assert.deepEqual(record.steps.map(step=>step.state),['success','expired','failed','success']);
    assert.match(record.steps[2].detail,/没有更早/);
    assert.deepEqual([record.priorFailures,record.failures],[1,1]);
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,v.private.seat).getByRole('status').filter({hasText:'等待新事件'}).waitFor();
    assert.equal(views.length,3);
});

test('a rehosted listener keeps its cooldown and merges evidence across speakers before waiting a third time',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.clock.install();
    const waiting=Promise.withResolvers(), nextSpeech=Promise.withResolvers(), views=[];
    t.after(()=>nextSpeech.resolve());
    const line='我想请旁听的候选人重新考虑。';
    const secondLine='再请你考虑是否退水。';
    let listener,speaker,windowId,next,rehoused=false,thirdSeq;
    const thirdLine='我也希望你考虑其他候选人。', lastLine='再补充一句。';
    host.on('websocket',socket=>socket.on('framereceived',({payload})=>{
        const m=JSON.parse(payload);
        if(m.event==='event_batch')thirdSeq??=m.events.find(e=>e.text===thirdLine)?.seq;
    }));
    await mockDecisions(context,async v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:true}};
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        if(v.private.seat===v.public.speaker){
            speaker??=v.private.seat;next??=v.public.speech.next;windowId??=v.clock.window;
            if(v.private.seat===speaker && v.batchesRemaining.speak===2)return {tool:'speak',args:{text:line}};
            if(v.private.seat===speaker && rehoused && v.batchesRemaining.speak===1)return {tool:'speak',args:{text:secondLine}};
            if(v.private.seat===next && v.batchesRemaining.speak===2)return {tool:'speak',args:{text:thirdLine}};
            if(v.private.seat===next && v.batchesRemaining.speak===1){await nextSpeech.promise;return {tool:'speak',args:{text:lastLine}};}
            return;
        }
        if(v.private.seat!==v.public.speech.next)listener??=v.private.seat;
        if(v.private.seat===listener){
            views.push(v);waiting.resolve();
            const waits=Array(3).fill({tool:'wait',args:{}});
            return views.length===1?[{tool:'append_note',args:{text:'字'.repeat(201)}},...waits,
                {tool:'recall',args:{query:'更早'}}]:waits;
        }
        return {tool:'wait',args:{}};
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-listener-'+n,{remember:true});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await waiting.promise;
    const openDispatch=async()=>{
        await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    };
    const waitingStatus=()=>botRow(host,listener).getByRole('status').filter({hasText:'等待新事件'}).waitFor();
    assert.ok(raw(views[0]).some(event=>event.text===line),'the empty opening did not trigger inference');
    await openDispatch();await waitingStatus();await button(host,'关闭侧栏').click();await host.reload();
    await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();await openDispatch();
    await botRow(host,listener).getByRole('checkbox').check();await button(host,'拉入当前房间').click();await waitingStatus();
    assert.equal(views.length,1,'restoring the same evidence must not spend another request');
    rehoused=true;
    await botRow(host,listener).getByRole('checkbox').uncheck();
    await botRow(host,speaker).getByRole('checkbox').check();
    await botRow(host,next).getByRole('checkbox').check();
    await button(host,'拉入当前房间').click();
    const user=views[0].roster.find(row=>row.seat===listener).user_id;
    const pending=()=>host.waitForFunction(user=>Object.entries(sessionStorage).some(([key,value])=>
        key.startsWith('lycan:host:requests:') && JSON.parse(key.slice('lycan:host:requests:'.length))[2]===user && JSON.parse(value).listening?.pending),user);
    await pending();
    await server.advanceCurrent(host,windowId);
    for(let i=0;i<150 && !thirdSeq;i++)await delay(40);
    assert.ok(thirdSeq);
    await host.waitForFunction(({user,thirdSeq})=>Object.entries(sessionStorage).some(([key,value])=>
        key.startsWith('lycan:host:requests:') && JSON.parse(key.slice('lycan:host:requests:'.length))[2]===user &&
        JSON.parse(value).listening?.through===thirdSeq),{user,thirdSeq});
    assert.equal(views.length,1,'neither new speech nor the handoff bypassed the cooldown');
    await host.clock.fastForward(LISTEN_COOLDOWN_MS);
    for(let i=0;i<150 && views.length<2;i++)await delay(40);
    assert.equal(views.length,2);
    assert.notEqual(views[1].clock.window,windowId);
    assert.deepEqual(views[1].feedback.steps.map(s=>[s.tool,s.state]),[
        ['append_note','failed'],['recall','failed'],['wait','success'],['wait','success'],['wait','success']]);
    assert.match(views[1].feedback.steps[0].detail,/200/);
    assert.match(views[1].feedback.steps[1].detail,/没有更早/);
    assert.equal(views[1].public.speaker,next);
    for(const text of [line,secondLine,thirdLine])assert.ok(raw(views[1]).some(event=>event.text===text),text);
    const waitSaved=count=>host.waitForFunction(({user,windowId,count})=>Object.keys(sessionStorage).some(key=>{
        if(!key.startsWith('lycan:host:requests:') || JSON.parse(key.slice('lycan:host:requests:'.length))[2]!==user)return false;
        const saved=JSON.parse(sessionStorage[key]);
        return saved.window===windowId && saved.count===count && saved.waitBasis && !saved.pendingBatch && !('wait' in saved.toolBatches);
    }),{user,windowId:views[1].clock.window,count});
    await waitSaved(1);
    nextSpeech.resolve();
    await pending();
    await host.clock.fastForward(LISTEN_COOLDOWN_MS);
    for(let i=0;i<150 && views.length<3;i++)await delay(40);
    assert.equal(views.length,3);
    assert.ok(views.every(v=>!('wait' in v.batchesRemaining) && v.options.some(a=>a.tool==='wait')));
    assert.equal(views[2].batchesRemaining.sheriff_candidacy,2);
    assert.ok(views[2].options.some(a=>a.tool==='sheriff_candidacy'));
    assert.ok(raw(views[2]).some(event=>event.text===lastLine));
    await waitSaved(2);
    await host.clock.fastForward(LISTEN_COOLDOWN_MS);
    assert.equal(views.length,3);
});

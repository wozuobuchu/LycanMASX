import assert from 'node:assert/strict';
import test from 'node:test';
import {gameServer} from './game-server.mjs';
import {LISTEN_COOLDOWN_MS} from '../src/ai/budget.ts';
import {openReleaseBrowser} from './release-browser.mjs';
import {button,enter,forwardSocket,openChat,player} from './room-browser.mjs';
import {verifyCampaign} from './election-evidence.mjs';
import {addSeat,botRow,openSeat,finishBoard,hostedRoom,mockDecisions,mockMove,recordedDecisionMetrics,selectDeal,tab,watchRoom} from './hosted-room.mjs';
import {forwardWithReceipts,holdNoteReceipt,seatCheckpoint,waitForDecision} from './fixtures/ai-dialogue.mjs';

const delay=ms=>new Promise(r=>setTimeout(r,ms));
const move=(option,args={})=>({tool:option.tool,args});
const raw=v=>v.history.flatMap(h=>h.recent);
const lastRecall=v=>v.feedback?.steps?.findLast(s=>s.tool==='recall' && s.state==='success')?.value;

function skipNight(v){
    if(v.clock.phase!=='night_actions')return;
    const skip=v.options.find(a=>a.action==='pass');
    if(skip)return move(skip);
}

// Reach the tenth request with valid auxiliary batches between pairs of validation errors.
function campaignBudgetMove(attempt){
    if(attempt===3)return {tool:'append_note',args:{text:'核对本窗竞选记录'}};
    if(attempt%3===0)return {tool:'recall',args:{query:'窗口'+attempt}};
    return {tool:'sheriff_candidacy',args:{standing:'invalid'}};
}

test('six seats sharing a key run concurrently while each retries or completes its own batch',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const sent=[], fast=Promise.withResolvers(), slow=Promise.withResolvers();
    const accepted=()=>trace.accepted.filter(r=>r.action==='sheriff_candidacy').map(r=>r.seat).sort();
    async function until(ready){
        for(let i=0;i<400;i++){if(ready())return;await delay(25);}
        assert.fail(JSON.stringify({sent:sent.map(v=>v.private.seat),accepted:accepted()}));
    }
    await mockDecisions(context,async v=>{
        const seat=v.private.seat;
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        sent.push(v);
        await (seat===0 ? slow : fast).promise;
        const signup={tool:'sheriff_candidacy',args:{standing:false}};
        const invalid={tool:'recall',args:{query:'更早'}};
        if(seat===1 && sent.filter(view=>view.private.seat===1).length===1)return invalid;
        if(seat===1)return [signup,{tool:'recall',args:{query:'警选'}}];
        if(seat===2)return [signup,invalid,{tool:'append_note',args:{text:'不参选'}}];
        return signup;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-all-shared');
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    const phase=host.locator('.live-phase[data-phase="sheriff_signup"]');
    try{
        await phase.waitFor({timeout:20000});
        await until(()=>sent.length>=6);
        assert.deepEqual(sent.map(v=>v.private.seat).sort(),[0,1,2,3,4,5]);
        assert.deepEqual(accepted(),[]);
        fast.resolve();
        await until(()=>accepted().length>=5);
        assert.deepEqual(accepted(),[1,2,3,4,5]);
        assert.ok(await phase.isVisible());
        const retry=sent[6];
        assert.equal(retry.private.seat,1);
        assert.equal(retry.batchesRemaining.recall,2);
        assert.match(retry.feedback.steps[0].detail,/没有更早/);
        for(const seat of [1,2]){
            const record=await waitForDecision(host,{window:retry.clock.window,seat,tool:'sheriff_candidacy',state:'success'});
            assert.deepEqual(record.steps.map(s=>s.state),seat===1?['success','success']:['failed','success','success']);
            assert.deepEqual([record.priorFailures,record.failures],[seat===1?1:0,0]);
        }
        slow.resolve();
        await phase.waitFor({state:'hidden'});
        assert.deepEqual(accepted(),[0,1,2,3,4,5]);
        assert.equal(sent.length,7);
    }finally{fast.resolve();slow.resolve();}
});

test('a late recall gets one action request while an ordinary retry leaves the queue and resumes next window',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const hands=new Map(), clocks=new Map(), requests=new Map(), accepted=[], signups=[[],[],[],[],[],[]], votes=[];
    let lateRequests=0;
    const latestClock=new Map();
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(m.data?.game_id)requests.set(route,{id:m.request_id,data:m.data});
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)hands.set(m.current_game.seat,{route,hand:m});
        const request=requests.get(route);
        if(m.ok && request?.id===m.request_id){
            const seat=[...hands].find(([,s])=>s.route===route)?.[0];
            accepted.push({seat,...request.data});
        }
        const clock=clocks.get(route);
        if(['room_snapshot','calibration'].includes(m.event) &&
            (!latestClock.has(route) || BigInt(m.version)>BigInt(latestClock.get(route).version)))latestClock.set(route,m);
        if(clock && clock.window===m.window_id && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:Math.max(0,clock.end-Date.now())}));
            return false;
        }
    });
    async function shorten(seat){
        const {route,hand}=hands.get(seat);
        clocks.set(route,{window:hand.window_id,end:Date.now()+7000});
        // A timing-only publication can already be newer than the last private snapshot.
        const latest=latestClock.get(route);
        const version=latest?.window_id===hand.window_id && BigInt(latest.version)>BigInt(hand.version) ? latest.version : hand.version;
        route.send(JSON.stringify({event:'calibration',room_id:hand.room_id,game_id:hand.game_id,
            window_id:hand.window_id,private_stream_id:hand.private_stream_id,version,remaining_ms:7000}));
        await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    }
    // Hold only the Worker that is retrying a failed fetch. It has not spent a second request yet.
    await host.evaluate(()=>{
        const send=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(message.kind==='decision'){
                const v=JSON.parse(message.observation);
                if(v.private.seat===1 && v.clock.phase==='sheriff_signup' && v.feedback?.detail==='厂商请求失败'){
                    window.releaseSignupRetry=()=>send.call(this,message,...args);
                    return;
                }
            }
            return send.call(this,message,...args);
        };
    });
    await mockDecisions(context,async(v,route)=>{
        const seat=v.private.seat;
        if(v.clock.phase==='sheriff_vote' && seat===0 && v.options.some(a=>a.tool==='vote')) {
            votes.push(v);
            if(votes.length<=2){
                await route.fulfill({status:503,json:{error:{message:'offline vote retry'}}});
                return;
            }
        }
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        signups[seat].push(v);
        if(seat===1){
            await route.fulfill({status:503,json:{error:{message:'offline signup retry'}}});
            return;
        }
        if(seat===0 && signups[0].length<9)return campaignBudgetMove(signups[0].length);
        if(seat===0 && signups[0].length===9){
            await shorten(seat);
            return {tool:'recall',args:{query:'public#'+v.history.find(s=>s.source==='public').recent.at(-1).seq}};
        }
        if(seat===4){
            if(++lateRequests===1){
                await shorten(seat);
                return {tool:'recall',args:{query:'警选'}};
            }
            await route.fulfill({status:503,json:{error:{message:'offline final action'}}});
            return;
        }
        if(seat===2 || seat===5){
            if(signups[seat].length===1)return {tool:'sheriff_candidacy',args:{standing:'invalid'}};
            if(signups[seat].length===2){
                await shorten(seat);
                const note={tool:'append_note',args:{text:'先核对警选记录'}};
                return seat===2 ? [{tool:'recall',args:{query:'警选'}},note] : note;
            }
        }
        return {tool:'sheriff_candidacy',args:{standing:seat===2 || seat===3}};
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-cutoff-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await host.waitForFunction(()=>!!window.releaseSignupRetry);
    const status=botRow(host,1).getByRole('status');
    await status.filter({hasText:'排队'}).waitFor();
    await shorten(1);
    // Revoking the queue budget must restore the previous error even if the Worker never becomes ready.
    await status.filter({hasText:'厂商请求失败'}).waitFor();
    await host.evaluate(()=>window.releaseSignupRetry());
    await botRow(host,4).getByRole('status').filter({hasText:'厂商请求失败'}).waitFor();
    const declared=(seat,standing)=>accepted.some(a=>a.seat===seat && a.action==='sheriff_candidacy' && a.standing===standing);
    for(let i=0;i<160 && !(declared(0,false) && declared(2,true) && declared(3,true) && declared(5,false));i++)await delay(40);
    assert.equal(signups[0].length,10);
    const final=signups[0][9];
    assert.ok(final.clock.remainingMs>0 && final.clock.remainingMs<=8000,`late follow-up had ${final.clock.remainingMs} ms remaining`);
    assert.deepEqual(final.options.map(a=>a.tool),['sheriff_candidacy','append_note','update_note','delete_note']);
    assert.equal(final.feedback.steps[0].tool,'recall');
    assert.equal(lastRecall(final).entries[0].event.seq,final.recallPage.query.slice('public#'.length));
    assert.equal('recalled' in final,false);
    assert.ok(declared(0,false) && declared(2,true) && declared(3,true));
    const lastSignup=await waitForDecision(host,{window:final.clock.window,seat:0,tool:'sheriff_candidacy',state:'success'});
    assert.equal(lastSignup.requestPurpose,'reserved');
    for(const seat of [2,5]){
        const prompts=signups[seat];
        assert.equal(prompts.length,seat===2?3:2,'only the successful recall reserves a late request');
        assert.equal(prompts[1].feedback.steps[0].state,'failed');
        const note=await waitForDecision(host,{window:final.clock.window,seat,tool:'append_note',state:'success'});
        assert.equal(note.priorFailures,1);
        assert.ok(declared(seat,seat===2));
        const signup=await waitForDecision(host,{window:final.clock.window,seat,tool:'sheriff_candidacy',state:'success',kind:seat===5?'automatic':undefined});
        if(seat===2){
            assert.ok(prompts[2].clock.remainingMs>0 && prompts[2].clock.remainingMs<=7000);
            assert.equal(signup.requestPurpose,'reserved');
        }else assert.match(signup.reason,/仅收到笔记/);
    }
    assert.equal(signups[1].length,1);
    assert.equal(lateRequests,2,'a failed post-recall fetch spends its reservation even below ten requests');
    assert.partialDeepStrictEqual(final.batchesRemaining,{recall:0,notes:1,sheriff_candidacy:2});
    assert.partialDeepStrictEqual(signups[1][0].batchesRemaining,{recall:2,notes:2,sheriff_candidacy:2});
    await server.advance();
    const voted=seat=>accepted.some(a=>a.seat===seat && a.action==='vote');
    for(let i=0;i<250 && !(voted(0) && voted(1));i++)await delay(50);
    assert.ok(voted(0) && voted(1));
    assert.equal(votes.length,3);
    assert.partialDeepStrictEqual(votes[0].batchesRemaining,{recall:2,notes:2,vote:2});
    const prior=votes[0].feedback.steps ? votes[0].feedback : votes[0].feedback.previousBatch;
    assert.ok(prior?.steps.length && prior.window!==votes[0].clock.window);
    const previousBatch={window:prior.window,steps:prior.steps};
    if(prior.automatic){
        // The signup receipt can precede the window transition and leave an automatic turn with no work.
        assert.equal(prior.detail,'已用完本窗 10 次调用，本席无待办');
        assert.equal(prior.modelBeforeAutomatic.window,prior.window);
        // The model sees JSON, while IndexedDB also preserves optional properties with an undefined value.
        assert.deepEqual(prior.steps,JSON.parse(JSON.stringify(lastSignup.steps)));
        assert.deepEqual(prior.modelBeforeAutomatic.steps,prior.steps);
        Object.assign(previousBatch,{automatic:true,detail:prior.detail,modelBeforeAutomatic:prior.modelBeforeAutomatic});
    }
    for(const v of votes.slice(1)){
        assert.equal(v.feedback.window,v.clock.window);
        assert.equal(v.feedback.detail,'厂商请求失败');
        assert.equal(v.feedback.steps,undefined);
        assert.deepEqual(v.feedback.previousBatch,previousBatch);
    }
});

test('window limits finish the tenth action, reset failures on success and resume a failure streak after rehosting',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.evaluate(()=>{
        let starts=0;
        const send=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(message.kind==='decision'){
                const v=JSON.parse(message.observation);
                if(v.clock.phase==='sheriff_signup' && v.private.seat===0 && ++starts===6)return;
            }
            return send.call(this,message,...args);
        };
    });
    const count=Array(6).fill(0), wolfAttempts=new Map();
    let signupWindow;
    await mockDecisions(context,(v,route)=>{
        const seat=v.private.seat, attack=v.options.find(a=>a.skill==='wolf_attack');
        if(attack){
            const attempt=(wolfAttempts.get(seat) ?? 0)+1;
            wolfAttempts.set(seat,attempt);
            return move(attack,{targets:[-1]});
        }
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        signupWindow=v.clock.window;
        const attempt=++count[seat];
        assert.equal(route.request().postDataJSON().thinking.type,'enabled');
        const invalid={tool:'sheriff_candidacy',args:{standing:'invalid'}};
        if(seat>=4)return {tool:'sheriff_candidacy',args:{standing:false}};
        if(seat===3 && attempt===3)return [{tool:'append_note',args:{text:'报名之前的判断'}},invalid];
        if(seat===0 && attempt===3)return {tool:'recall',args:{query:'窗口'+attempt}};
        if((seat===1 || seat===2) && attempt<10)return campaignBudgetMove(attempt);
        if(attempt===10){
            assert.deepEqual(v.options.map(a=>a.tool),['sheriff_candidacy','append_note','update_note','delete_note']);
            if(seat===1)return {tool:'sheriff_candidacy',args:{standing:true}};
        }
        return invalid;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-budget-'+n,{effort:'low',remember:n===0});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="sheriff_signup"]').waitFor({timeout:45000});
    const signups=()=>trace.accepted.filter(a=>a.window_id===signupWindow && a.action==='sheriff_candidacy');
    for(let i=0;i<220 && signups().length<5;i++)await delay(50);
    assert.deepEqual(count,[5,10,10,3,1,1]);
    assert.deepEqual([...wolfAttempts.values()],[3,3]);
    assert.deepEqual(signups().map(a=>[a.seat,a.standing]).sort(),[[1,true],[2,false],[3,false],[4,false],[5,false]]);
    const records=await host.evaluate(async window=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        try{
            const rows=await new Promise(ok=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);});
            return rows.filter(e=>e.window===window);
        }finally{db.close();}
    },signupWindow);
    for(const [seat,reason] of [[2,/10 次调用/],[3,/连续失败 3 轮/]]){
        const fallback=records.find(e=>e.kind==='automatic' && e.seat===seat && e.steps[0]?.tool==='sheriff_candidacy');
        assert.match(fallback.reason,reason);
        assert.deepEqual(fallback.steps.map(s=>[s.args,s.state]),[[{standing:false},'success']]);
    }
    assert.ok(records.some(e=>e.seat===3 && e.steps?.[0]?.tool==='append_note' && e.steps[0].state==='success' && e.steps[1].state==='failed'));
    await host.reload();
    await host.locator('.live-phase[data-window="'+signupWindow+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,0).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    for(let i=0;i<160 && signups().length<6;i++)await delay(50);
    assert.equal(count[0],6);
    assert.deepEqual(signups().filter(a=>a.seat===0).map(a=>a.standing),[false]);
});

for(const rejected of [false,true]) test('the third failure during recovery skips signup and a late '+
    (rejected?'rejection':'acceptance')+' corrects the retired window',{timeout:45000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const syncing=Promise.withResolvers(), resume=Promise.withResolvers();
    t.after(()=>resume.resolve());
    let actor,hand,signup,signupId,heldReceipt,calls=0;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===0){actor=route;hand=m;}
        if(route===actor && m.ok && m.request_id===signupId){heldReceipt=m;return false;}
    },(m,route)=>{
        if(route!==actor)return;
        if(m.data?.action==='sheriff_candidacy'){
            signupId=m.request_id;
            if(rejected){
                heldReceipt={op:m.op,request_id:m.request_id,ok:false,error:'stale_window'};
                return false;
            }
        }
        if(calls===3 && m.op==='sync_events'){syncing.resolve();return resume.promise;}
    });
    await mockDecisions(context,async(v,route)=>{
        if(v.clock.phase==='sheriff_speech')return;
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==0)return {tool:'sheriff_candidacy',args:{standing:[2,3].includes(v.private.seat)}};
        signup=v.clock.window;
        if(++calls===3){
            // A missing page starts a replay without changing the current action window.
            actor.send(JSON.stringify({...hand,event:'page',kind:'private_snapshot',index:1,fragment:'',last:true}));
            await syncing.promise;
        }
        await route.fulfill({status:503,json:{error:{message:'offline failure'}}});
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-replay-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await syncing.promise;
    const signups=()=>accepted.filter(w=>w.window_id===signup && w.action==='sheriff_candidacy');
    for(let n=0;n<150 && signups().length<5;n++)await delay(40);
    assert.equal(signups().length,5);
    const recorded=async({win,state})=>{
        const db=await new Promise((ok,fail)=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
        try {
            const entries=await new Promise((ok,fail)=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
            const rows=entries.filter(e=>e.window===win && e.seat===0);
            if(state==='failures')return rows.filter(e=>e.result?.status===503).length===3;
            const automatic=rows.filter(e=>e.kind==='automatic' && e.steps.some(s=>s.tool==='sheriff_candidacy'));
            return automatic.length===1 && automatic[0].steps[0].state===state && automatic[0].outcome;
        } finally {db.close();}
    };
    await host.waitForFunction(recorded,{win:signup,state:'failures'});
    resume.resolve();
    if(rejected){
        for(let i=0;i<150 && !heldReceipt;i++)await delay(40);
        assert.ok(heldReceipt);
        await server.advance();
    }
    await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor();
    await host.waitForFunction(recorded,{win:signup,state:'unconfirmed'});
    assert.equal(calls,3);
    assert.deepEqual(signups().filter(w=>w.seat===0).map(w=>w.standing),rejected?[]:[false]);
    assert.ok(heldReceipt);
    actor.send(JSON.stringify(heldReceipt));
    const state=rejected?'expired':'success', detail=rejected?'stale_window':'已受理';
    const corrected=await host.waitForFunction(recorded,{win:signup,state});
    assert.equal(await corrected.jsonValue(),'不竞选，'+detail);
    const feedback=await host.evaluate(({user,win})=>{
        const key=Object.keys(sessionStorage).find(k=>k.startsWith('lycan:host:batch:') && JSON.parse(k.slice('lycan:host:batch:'.length))[2]===user);
        const entry=JSON.parse(sessionStorage.getItem(key));
        return entry.window===win ? entry : entry.previousBatch;
    },{user:hand.user_id,win:signup});
    assert.equal(feedback.steps[0].state,state);
    assert.equal(feedback.steps[0].detail,detail);
    assert.equal(feedback.automatic,true);
    assert.equal(feedback.window,signup);
    assert.equal(feedback.modelBeforeAutomatic.window,signup);
    assert.equal(feedback.modelBeforeAutomatic.detail,'厂商请求失败');
    assert.equal(feedback.steps[0].lateReceipt.previous,'unconfirmed');
    assert.ok(feedback.detail.endsWith('不竞选，'+detail));
});

for(const changeWindow of [false,true]) test('a tenth signup reply during replay '+(changeWindow?'expires on window change':'keeps its chosen standing'),{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const syncing=Promise.withResolvers(),resume=Promise.withResolvers();
    t.after(()=>resume.resolve());
    let socket,hand,windowId,calls=0;
    const submissions=[];
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===0){socket=route;hand=m;}
    },(m,route)=>{
        if(route!==socket)return;
        if(m.data?.action==='sheriff_candidacy')submissions.push(m.data);
        if(calls===10 && m.op==='sync_events'){syncing.resolve();return resume.promise;}
    });
    await mockDecisions(context,async v=>{
        if(v.clock.phase==='sheriff_speech')return;
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==0)return {tool:'sheriff_candidacy',args:{standing:v.private.seat<=2}};
        windowId=v.clock.window;
        if(++calls<10)return campaignBudgetMove(calls);
        socket.send(JSON.stringify({...hand,event:'page',kind:'private_snapshot',index:1,fragment:'',last:true}));
        await syncing.promise;
        return [{tool:'append_note',args:{text:'同步时返回的笔记'}},{tool:'sheriff_candidacy',args:{standing:true}}];
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-paid-replay-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await syncing.promise;
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,0).getByRole('status').filter({hasText:'等待对局记录同步'}).waitFor();
    assert.deepEqual(submissions,[]);
    if(changeWindow)await server.advance();
    resume.resolve();
    await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor();
    const decisions=()=>accepted.filter(a=>a.seat===0 && a.action==='sheriff_candidacy' && a.window_id===windowId);
    const signup=await waitForDecision(host,{window:windowId,seat:0,tool:'sheriff_candidacy',state:changeWindow?'expired':'success'});
    const last=await waitForDecision(host,{window:windowId,seat:0,batchId:signup.batchId,tool:'append_note',state:'success'});
    if(changeWindow)assert.equal(last.outcome,'已过期');
    assert.equal(last.steps[1].args.standing,true);
    assert.equal(calls,10);
    assert.deepEqual(submissions.map(a=>a.standing),changeWindow?[]:[true]);
    assert.deepEqual(decisions().map(a=>a.standing),changeWindow?[]:[true]);
    assert.deepEqual(last.steps.map(s=>s.state),['success',changeWindow?'expired':'success']);
    assert.equal(last.steps[0].args.text,'同步时返回的笔记');
});

test('disabled models complete mandatory idol and dream choices and pass optional night skills',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await button(host,'关闭侧栏').click();await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    for(const [name,count] of Object.entries({狼人:2,平民:2,摄梦人:1,孤独少女:1,预言家:0,猎人:0,愚者:0,女巫:0}))
        await host.getByRole('spinbutton',{name,exact:true}).fill(String(count));
    await button(host,'应用配牌与房规').click();await host.locator('[data-preset="custom"]').waitFor();
    await button(host,'关闭配置').click();await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    const attempts=[];
    await mockDecisions(context,async(v,route)=>{
        attempts.push(v.private.seat);
        await route.fulfill({status:402,json:{error:{message:'offline balance'}}});
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-mandatory-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const signups=()=>trace.accepted.filter(a=>a.phase==='sheriff_signup' && a.standing===false);
    for(let i=0;i<300 && signups().length<6;i++)await delay(50);
    assert.equal(signups().length,6);
    assert.equal(new Set(attempts).size,6);
    assert.equal(attempts.length,6);
    for(const name of ['choose_idol','dream']){
        const uses=trace.accepted.filter(a=>a.skill===name && a.night===1);
        assert.equal(uses.length,1);
        assert.ok(uses[0].targets.length===1 && Number.isInteger(uses[0].targets[0]));
    }
    assert.equal(trace.accepted.filter(a=>a.action==='pass' && trace.roles.get(a.seat)==='werewolf' && a.night===1).length,2);
    assert.deepEqual(trace.rejected,[]);
});

for(const [skill,role] of [['self_destruct','werewolf'],['self_destruct_attack','white_wolf_king'],['duel','knight']])
test('a listener can interrupt the first public line with '+skill,{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const size=skill==='self_destruct'?6:10;
    const host=await hostedRoom(context,origin,server,size===6?'six_player_open':'ten_knight_white_wolf_king',{spectate:true});
    const line='请各位核对我的发言。', views=[];
    let actor;
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:false}};
        if(v.clock.phase!=='day_speech')return skipNight(v) ?? mockMove(v);
        if(v.private.seat===v.public.speaker){
            // If the selected skill holder speaks first, hand over without waking the audience.
            if(v.private.role===role)return {tool:'end_speak',args:{}};
            if(v.batchesRemaining.speak===2)return {tool:'speak',args:{text:line}};
            return;
        }
        views.push(v);
        const option=v.options.find(a=>a.skill===skill);
        if(actor!==undefined || !option || v.private.role!==role)return {tool:'wait',args:{}};
        actor=v.private.seat;
        return move(option,{targets:option.max_targets ? [v.public.speaker] : []});
    });
    for(let n=0;n<size;n++)await addSeat(host,n,'deepseek','offline-interrupt-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="day_speech"]').waitFor({timeout:20000});
    const interrupted=()=>trace.accepted.find(a=>a.skill===skill && a.seat===actor);
    for(let i=0;i<150 && !interrupted();i++)await delay(40);
    const action=interrupted();
    assert.ok(action,'the fixture accepted the interrupt before a full cooldown elapsed');
    const decision=views.find(v=>v.private.seat===actor);
    assert.equal(action.window_id,decision.clock.window);
    assert.notEqual(action.seat,decision.public.speaker);
    assert.ok(raw(decision).some(e=>e.text===line && e.window_id===action.window_id));
    assert.deepEqual(action.targets,skill==='self_destruct'?[]:[decision.public.speaker]);
});

for(const dispatched of [false,true]) test(dispatched
    ? 'a listening knight replaces an in-flight decision before the cooldown when a target leaves'
    : 'a queued listener consumes the updated duel targets exactly once when a player leaves',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'ten_knight_white_wolf_king',{spectate:true});
    await host.clock.install();
    if(!dispatched)await host.evaluate(()=>{
        const send=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(message.kind==='decision' && !window.queuedDuel){
                const v=JSON.parse(message.observation);
                if(v.private.seat!==v.public.speaker && v.options.some(a=>a.skill==='duel')){
                    window.queuedDuel=v;return;
                }
            }
            return send.call(this,message,...args);
        };
    });
    const views=[], sent=Promise.withResolvers(), reply=Promise.withResolvers();
    t.after(()=>reply.resolve());
    await mockDecisions(context,async v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:false}};
        if(v.clock.phase!=='day_speech')return skipNight(v) ?? mockMove(v);
        if(v.private.seat===v.public.speaker){
            if(v.private.role==='knight')return {tool:'end_speak',args:{}};
            if(v.batchesRemaining.speak===2)return {tool:'speak',args:{text:'请核对场上的人数。'}};
            return;
        }
        if(v.private.role==='knight'){
            views.push(v);
            if(dispatched && views.length===1){sent.resolve(v);await reply.promise;}
        }
        return {tool:'wait',args:{}};
    });
    const changed=Promise.withResolvers();
    let leaving;
    if(dispatched)host.on('websocket',socket=>socket.on('framereceived',({payload})=>{
        const m=JSON.parse(payload);
        if(leaving!==undefined && m.event==='private_snapshot' && m.current_game?.seat===views[0]?.private.seat &&
            m.actions.some(a=>a.skill==='duel' && !a.candidates.includes(leaving)))changed.resolve();
    }));
    for(let n=0;n<10;n++)await addSeat(host,n,'deepseek','offline-queued-duel-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const first=dispatched ? await sent.promise : await host.waitForFunction(()=>window.queuedDuel).then(h=>h.jsonValue());
    const targets=v=>v.options.find(a=>a.skill==='duel').candidates;
    leaving=targets(first).find(seat=>seat!==first.public.speaker && trace.roles.get(seat)==='villager');
    assert.notEqual(leaving,undefined);
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await openSeat(host,leaving);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    if(dispatched){
        await changed.promise;
        reply.resolve();
    }
    const entry=await waitForDecision(host,{window:first.clock.window,seat:first.private.seat,tool:'wait',state:'success'});
    assert.equal(entry.requestPurpose,dispatched?'replacement':'first');
    assert.equal(views.length,dispatched?2:1);
    assert.ok(!targets(views.at(-1)).includes(leaving));
    const user=first.roster.find(p=>p.seat===first.private.seat).user_id;
    const saved=()=>host.evaluate(id=>JSON.parse(Object.entries(sessionStorage).find(([k])=>k.startsWith('lycan:host:requests:') &&
        JSON.parse(k.slice('lycan:host:requests:'.length))[2]===id)[1]),user);
    assert.equal((await saved()).listening.pending,false);
    await host.clock.fastForward(LISTEN_COOLDOWN_MS);
    assert.equal((await saved()).count,dispatched?2:1);
});

test('a speaker can use a skill after speaking, or hand over immediately with one inference',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const roles=new Map(), turns=new Map();
    let invalidNotes=0, noteFallback=false;
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let interruptSocket, interruptWindow, interruptRequest, confirmed=false, releaseBoard=false;
    const skillSpeech='我先发言，再使用技能。';
    let speechSocket, speechRequest;
    const held=[], afterInterrupt=[];
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && m.current_game)roles.set(seat,m.current_game.role);
        // The skill still depends on confirmed speech. Its echo is available only during replay.
        if(route===speechSocket && ((m.ok && m.request_id===speechRequest) ||
            (m.event==='event_batch' && m.events.some(e=>e.text===skillSpeech))))return false;
        if(route!==interruptSocket)return;
        if(m.request_id===interruptRequest && m.ok)confirmed=true;
        if(!releaseBoard && m.window_id!==interruptWindow &&
            ['room_snapshot','private_snapshot','calibration','event_batch'].includes(m.event)){
            held.push(m);return false;
        }
    },(m,route)=>{
        if(m.data?.text===skillSpeech){speechSocket=route;speechRequest=m.request_id;}
        if(route===interruptSocket && m.data?.window_id===interruptWindow)afterInterrupt.push(m.data.action);
        if(m.data?.window_id===interruptWindow && m.data?.action==='use_skill'){
            interruptSocket=route;interruptRequest=m.request_id;
        }
    });
    await mockDecisions(context,v=>{
        const opt=name=>v.options.find(a=>a.tool===name);
        if(v.clock.phase==='sheriff_signup') {
            if(v.private.seat===0) {
                if(invalidNotes<2){
                    assert.ok(opt('append_note'));
                    return move(opt('append_note'),{text:++invalidNotes===1?'   ':'🐺'.repeat(201)});
                }
                if(!noteFallback) assert.ok(opt('append_note') && v.feedback.steps.some(s=>s.detail.includes('笔记')));
                noteFallback=true;
            }
            const firstGood=[...roles].find(([,role])=>role!=='werewolf')?.[0];
            return move(opt('sheriff_candidacy'),{standing:v.private.role==='werewolf' || v.private.seat===firstGood});
        }
        if(v.clock.phase!=='sheriff_speech' || v.public.speaker!==v.private.seat)
            return skipNight(v) ?? mockMove(v);
        const state=turns.get(v.clock.window) ?? {seat:v.private.seat, calls:[]};
        turns.set(v.clock.window,state);
        const skill=v.options.find(a=>a.skill==='self_destruct');
        if(skill && turns.size>1)interruptWindow=v.clock.window;
        const action=skill && turns.size>1
            ? [move(skill),move(opt('speak'),{text:skillSpeech}),move(opt('end_speak'))]
            : [move(opt('end_speak')),move(opt('speak'),{text:'我说完了。'}),move(opt('append_note'),{text:'发言交棒之前保存'})];
        state.calls.push(action.map(a=>a.tool));
        return action;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-speech-tool-'+n);
    await button(host,'关闭侧栏').click(); await button(host,'开始发牌').click();
    await host.waitForFunction(()=>document.querySelector('.live-phase')?.dataset.phase==='sheriff_speech');
    for(let i=0;i<300 && !(confirmed && held.length);i++)await delay(50);
    assert.ok(confirmed && held.length);
    await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    releaseBoard=true;for(const m of held)interruptSocket.send(JSON.stringify(m));
    assert.equal(invalidNotes,2);
    assert.ok(accepted.some(a=>a.action==='sheriff_candidacy' && a.seat===0));
    const first=[...turns.entries()][0];
    assert.ok(first);
    assert.deepEqual(first[1].calls,[['end_speak','speak','append_note']]);
    const writes=window=>accepted.filter(a=>a.window_id===window && a.seat===turns.get(window)?.seat);
    assert.deepEqual(writes(first[0]).map(a=>a.action),['game_chat','end_speech']);
    const recorded=await host.waitForFunction(async windowId=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        try {
            const entries=await new Promise(ok=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);});
            return entries.find(e=>e.window===windowId && e.result?.calls?.some(c=>c.tool==='speak'))?.steps;
        } finally { db.close(); }
    },first[0]);
    assert.deepEqual((await recorded.jsonValue()).map(s=>[s.tool,s.state,s.index]),[['append_note','success',2],['speak','success',1],['end_speak','success',0]]);
    await recorded.dispose();
    const skill=accepted.find(a=>a.window_id===interruptWindow && a.action==='use_skill');
    assert.ok(skill);
    assert.deepEqual(writes(skill.window_id).map(a=>a.action),['game_chat','use_skill']);
    assert.deepEqual(turns.get(skill.window_id).calls,[['use_skill_'+skill.skill_instance_id,'speak','end_speak']]);
    const batch=await host.waitForFunction(async win=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        try {
            const rows=await new Promise(ok=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);});
            return rows.find(e=>e.window===win && e.steps?.some(s=>s.tool.startsWith('use_skill_') && s.state==='success'))?.steps;
        } finally {db.close();}
    },skill.window_id);
    assert.deepEqual((await batch.jsonValue()).map(s=>s.state),['success','success','expired']);
    await batch.dispose();
    assert.deepEqual(afterInterrupt,[]);
});

test('a failed withdrawal preserves interleaved notes, recall and speech but blocks handoff',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let seat, window, feedback, second;
    await mockDecisions(context,v=>{
        const option=name=>v.options.find(a=>a.tool===name);
        if(v.clock.phase==='sheriff_signup')return move(option('sheriff_candidacy'),{standing:v.private.seat<4});
        if(v.clock.phase==='sheriff_speech' && v.private.seat===v.public.speaker && v.options.some(a=>a.tool==='sheriff_candidacy')){
            seat??=v.private.seat;
            if(seat===v.private.seat && !window){
                window=v.clock.window;
                return [move(option('end_speak')),move(option('speak'),{text:'我想先说明判断。'}),
                    move(option('append_note'),{text:'第一条'}),move(option('recall'),{query:'3号'}),
                    move(option('recall'),{query:'警选'}),move(option('append_note'),{text:'第二条'}),
                    move(option('sheriff_candidacy'),{standing:'非法值'})];
            }
            if(seat===v.private.seat && v.clock.window===window){
                feedback=v.feedback;
                assert.deepEqual(v.notes.map(n=>n.text),['第一条','第二条']);
                assert.ok(option('append_note') && option('speak'));
                assert.partialDeepStrictEqual(v.batchesRemaining,{recall:1,notes:1,speak:1});
                assert.ok(option('end_speak') && !('end_speak' in v.batchesRemaining));
                assert.match(feedback.steps.find(step=>step.state==='failed').detail,/standing 收到 "非法值".*\[false\]/);
                return [move(option('sheriff_candidacy'),{standing:false}),move(option('append_note'),{text:'准备退水'})];
            }
            if(v.private.seat!==seat && second===undefined){
                second=v.private.seat;
                return [move(option('sheriff_candidacy'),{standing:false}),move(option('speak'),{text:'我发言后退水。'})];
            }
        }
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-partial-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    // Both withdrawals can finish the speech phase between two UI polls.
    for(let i=0;i<750 && !trace.accepted.some(a=>a.seat===second && a.phase==='sheriff_speech' && a.standing===false);i++)await delay(60);
    assert.deepEqual(feedback?.steps.map(s=>[s.tool,s.state]),[
        ['append_note','success'],['recall','success'],['recall','success'],['append_note','success'],
        ['speak','success'],['sheriff_candidacy','failed'],['end_speak','skipped']]);
    const withdrawal=await waitForDecision(host,{window,seat,tool:'sheriff_candidacy',state:'success'});
    assert.deepEqual(withdrawal.steps.map(s=>s.tool),['append_note','sheriff_candidacy']);
    assert.equal(withdrawal.outcome,'已受理');
    assert.deepEqual(feedback.steps.filter(s=>s.tool==='recall').map(s=>s.value.query),['3号','警选']);
    for(const who of [seat,second])
        assert.deepEqual(trace.accepted.filter(a=>a.seat===who && a.phase==='sheriff_speech').map(a=>a.action),['game_chat','sheriff_candidacy']);
});

test('three failed batches preserve the candidate’s speech, hand over once and still allow withdrawal in sheriff PK',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let failures=0, speechWindow, afterHandoff;
    await mockDecisions(context,v=>{
        const seat=v.private.seat, phase=v.clock.phase;
        if(seat===0 && failures===3 && v.clock.window!==speechWindow)afterHandoff??=v.feedback;
        if(phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:seat<2}};
        if(phase==='sheriff_speech' && v.public.speaker===seat){
            if(seat!==0)return {tool:'end_speak',args:{}};
            speechWindow=v.clock.window;
            const invalid={tool:'sheriff_candidacy',args:{standing:'invalid'}};
            if(failures===1){
                const [failed,skipped]=v.feedback.steps;
                assert.equal(failed.state,'failed');
                assert.equal(skipped.state,'skipped');
                assert.match(skipped.detail,/前项未成功，未执行.*standing.*invalid/);
            }
            if(++failures<3)return failures===1 ? [invalid,invalid] : invalid;
            return [{tool:'speak',args:{text:'这轮我继续竞选。'}},invalid,{tool:'end_speak',args:{}}];
        }
        if(phase==='sheriff_vote')return {tool:'vote',args:{target:seat%2}};
        if(phase==='tie_speech' && seat===0)return {tool:'sheriff_candidacy',args:{standing:false}};
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-pk-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const withdrew=()=>trace.accepted.some(a=>a.seat===0 && a.phase==='tie_speech' && a.voteKind==='sheriff' && a.standing===false);
    for(let i=0;i<400 && !withdrew();i++)await delay(50);
    assert.ok(withdrew());
    assert.equal(failures,3);
    assert.equal(afterHandoff.steps[0].tool,'end_speak');
    assert.equal(afterHandoff.modelBeforeAutomatic.window,speechWindow);
    assert.deepEqual(afterHandoff.modelBeforeAutomatic.steps.map(s=>[s.tool,s.state]),[
        ['speak','success'],['sheriff_candidacy','failed'],['end_speak','skipped'],
    ]);
    assert.deepEqual(trace.accepted.filter(a=>a.seat===0 && a.window_id===speechWindow).map(a=>a.action),['game_chat','end_speech']);
    const metrics=await recordedDecisionMetrics(host);
    assert.deepEqual([metrics[0].invalid,metrics[0].invalidCalls],[3,4]);
});

for(const changedWindow of [false,true]) test('a rehosted candidate verifies its tenth speech batch '+
    (changedWindow?'and leaves the old withdrawal in the recording':'and finishes the chosen withdrawal'),{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const spoken=Promise.withResolvers(), line='我发言后正式退水。';
    let actor,windowId,oldSocket,chatId,calls=0;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(route!==oldSocket)return;
        if(m.ok && m.request_id===chatId)spoken.resolve();
        return false; // The new host must verify the chat from its own feed.
    },(m,route)=>{
        if(m.data?.text===line){oldSocket=route;chatId=m.request_id;}
    });
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==v.public.speaker)return {tool:'wait',args:{}};
        actor??=v.private.seat;windowId??=v.clock.window;
        if(v.clock.window!==windowId)return;
        if(++calls<10)return campaignBudgetMove(calls);
        return [{tool:'sheriff_candidacy',args:{standing:false}},{tool:'speak',args:{text:line}}];
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-resumed-batch-'+n,{remember:n<3});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await spoken.promise;
    const checkpoint=await host.evaluate(()=>Object.entries(sessionStorage).filter(([k])=>k.startsWith('lycan:host:requests:'))
        .map(([,v])=>JSON.parse(v)).find(v=>v.count===10));
    assert.deepEqual(checkpoint?.pendingBatch?.remaining.map(c=>c.tool),['speak','sheriff_candidacy']);
    await host.reload();await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    if(changedWindow){
        await server.advance();
        await host.waitForFunction(win=>document.querySelector('.live-phase')?.dataset.window!==win,windowId);
    }
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,actor).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    const writes=()=>accepted.filter(a=>a.seat===actor && a.window_id===windowId);
    const {steps}=await waitForDecision(host,{window:windowId,seat:actor,kind:'restored'});
    assert.deepEqual(steps.map(s=>[s.tool,s.state,s.detail]),[
        ['speak','success','已受理'],changedWindow?['sheriff_candidacy','expired','原行动窗口已结束']:['sheriff_candidacy','success','已受理'],
    ]);
    assert.deepEqual(writes().map(a=>[a.action,a.standing]),changedWindow?[['game_chat',undefined]]:[['game_chat',undefined],['sheriff_candidacy',false]]);
    assert.equal(calls,10);
});

for(const requestNumber of [1,10]) test(requestNumber===1
    ? 'an acknowledged sequence with a missing first speech echo still lets the speaker hand off'
    : 'a lost tenth speech allows one handoff and its late receipt preserves the earlier note',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const line='我说完了，请下一位发言。', writes=[];
    let windowId,actor,speechId,socket,receipt,calls=0;
    await forwardWithReceipts(host,server.url,(m,route)=>{
        if(route!==socket)return;
        if(m.request_id===speechId && m.ok){receipt=m;return false;}
        if(m.events?.some(e=>e.text===line))return false;
    },(m,route)=>{
        if(m.data?.text===line){socket=route;speechId=m.request_id;}
        if(route===socket && m.data?.window_id===windowId)writes.push(m.data);
    });
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==v.public.speaker)return {tool:'wait',args:{}};
        windowId??=v.clock.window;actor??=v.private.seat;
        if(v.clock.window!==windowId)return;
        if(++calls<requestNumber)return campaignBudgetMove(calls);
        return [{tool:'end_speak',args:{text:'交棒时忽略此项'}},{tool:'speak',args:{text:line,extra:'私有多余字段'}},
            {tool:'append_note',args:{text:'本次发言的依据'}}];
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-lost-speech-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor();
    for(let i=0;i<300 && !(receipt && writes.length>=2);i++)await delay(50);
    assert.ok(receipt);
    assert.deepEqual(writes.map(w=>w.action),['game_chat','end_speech']);
    assert.ok(BigInt(writes[1].sequence)>BigInt(writes[0].sequence));
    assert.ok(!('extra' in writes[0]) && !('text' in writes[1]));
    let batchId;
    for(const state of ['unconfirmed','success']){
        if(state==='success')socket.send(JSON.stringify(receipt));
        const model=await waitForDecision(host,{window:windowId,seat:actor,batchId,tool:'speak',state});
        batchId??=model.batchId;
        assert.deepEqual(model.steps.map(s=>[s.tool,s.state]),[['append_note','success'],['speak',state],['end_speak','success']]);
        assert.equal(model.steps[0].index,2);
        assert.equal(model.steps[0].value.id,requestNumber===1?1:2);
        const speech=model.steps[1];
        assert.equal(speech.protocolCheck.window,windowId);
        assert.ok(BigInt(speech.protocolCheck.lastSequence)>=BigInt(speech.sequence));
        if(state==='success')assert.deepEqual(speech.lateReceipt,{previous:'unconfirmed',state:'accepted'});
        assert.ok(!JSON.stringify(model).includes('私有多余字段') && !JSON.stringify(model).includes('交棒时忽略此项'));
    }
    assert.equal(calls,requestNumber);
    assert.equal(writes.length,2);
});

test('a confirmed pass hides the declined wolf attack while the board lags',{timeout:45000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const followUp=Promise.withResolvers();
    let actor,windowId,passSocket;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(route===passSocket && m.event)return false;
    },(m,route)=>{if(m.data?.action==='pass' && m.data.window_id===windowId)passSocket=route;});
    await mockDecisions(context,v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(actor===undefined && attack){
            actor=v.private.seat;windowId=v.clock.window;
            return {tool:'pass',args:{}};
        }
        if(v.clock.window!==windowId)return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==actor)return;
        followUp.resolve(v.options.map(a=>a.tool));
        return {tool:'wait',args:{}};
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-pass-lag-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const tools=await followUp.promise;
    assert.ok(tools.includes('faction_chat') && !tools.includes('pass') && !tools.some(name=>name.startsWith('use_skill_')));
    assert.deepEqual(accepted.filter(a=>a.seat===actor && a.window_id===windowId).map(a=>a.action),['pass']);
});

test('a wolf can correct the second private message after passing without a new peer message',{timeout:45000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const chat=text=>({tool:'faction_chat',args:{text}});
    const prompts=[];
    let actor,windowId;
    await mockDecisions(context,v=>{
        if(v.clock.step!=='wolves')return skipNight(v) ?? mockMove(v);
        if(v.options.some(a=>a.skill==='wolf_attack'))actor??=v.private.seat;
        if(v.private.seat!==actor)return; // Keep the packmate silent and the window open.
        windowId=v.clock.window;
        prompts.push(v);
        if(prompts.length===1)return {tool:'pass',args:{}};
        if(prompts.length===2)return [chat('今晚我放弃。'),chat('   ')];
        return chat('补充我的理由。');
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-chat-correction-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    const writes=()=>trace.accepted.filter(a=>a.seat===actor && a.window_id===windowId);
    for(let i=0;i<150 && writes().length<3;i++)await delay(40);
    assert.equal(prompts.length,3);
    assert.deepEqual(prompts[2].feedback.steps.map(s=>s.state),['success','failed']);
    assert.equal(prompts[2].batchesRemaining.faction_chat,1);
    assert.deepEqual(writes().map(a=>a.text ?? a.action),['pass','今晚我放弃。','补充我的理由。']);
});

test('a hosted seat automatically passes or hands off when only finishing actions remain',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let night, speech;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event!=='private_snapshot' || !m.current_game)return;
        if(!night && m.actions.some(a=>a.action==='pass'))night={seat,window:m.window_id,calls:0};
        if(!speech && m.actions.some(a=>a.action==='end_speech'))speech={seat,window:m.window_id,calls:0};
        const target=[night,speech].find(s=>s && s.seat===seat && s.window===m.window_id);
        if(!target)return;
        // Keep just the real pass, or the speaker's real public chat and handoff.
        const actions=m.actions.filter(a=>target===night ? a.action==='pass' :
            a.action==='end_speech' || (a.action==='game_chat' && a.channel==='game'));
        route.send(JSON.stringify({...m,actions}));
        return false;
    });
    await mockDecisions(context,v=>{
        if(v.clock.window===night?.window && v.private.seat===night.seat)night.calls++;
        if(v.clock.window===speech?.window && v.private.seat===speech.seat){
            speech.calls++;
            const speak=v.options.find(a=>a.tool==='speak');
            if(speak)return move(speak,{text:'第'+speech.calls+'批公开发言'});
        }
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-auto-finish-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    for(let i=0;i<600 && !speech;i++)await delay(50);
    assert.ok(night && speech,'reached both the night skill window and the speaking window');
    for(const [target,tool,writes] of [[night,'pass',['pass']],[speech,'end_speak',['game_chat','game_chat','end_speech']]]){
        const {reason}=await waitForDecision(host,{seat:target.seat,window:target.window,kind:'automatic',tool,state:'success'});
        assert.equal(reason,'本窗只剩结束行动');
        assert.deepEqual(accepted.filter(a=>a.seat===target.seat && a.window_id===target.window).map(a=>a.action),writes);
    }
    assert.equal(night.calls,0);
    assert.equal(speech.calls,2);
});

test('a speaker hands off while its model is still thinking if speaking permission disappears',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const rooms=new Map(), hands=new Map(), thinking=Promise.withResolvers();
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='room_snapshot')rooms.set(route,m);
        if(m.event==='private_snapshot' && m.current_game)hands.set(seat,{route,hand:m});
    });
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.options.some(a=>a.tool==='end_speak')){
            thinking.resolve(v);
            return; // Leave the paid request outstanding while its permissions change.
        }
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-thinking-handoff-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const v=await thinking.promise;
    assert.ok(v.options.some(a=>a.tool==='speak'));
    const seat=v.private.seat, window=v.clock.window, {route,hand}=hands.get(seat), room=rooms.get(route);
    const version=String(BigInt(room.version)+1n);
    route.send(JSON.stringify({...room,version,remaining_ms:5000}));
    route.send(JSON.stringify({...hand,version,remaining_ms:5000,actions:hand.actions.filter(a=>a.action==='end_speech')}));
    const record=await waitForDecision(host,{seat,window,kind:'automatic',tool:'end_speak',state:'success'});
    assert.equal(record.reason,'本窗只剩结束行动');
    assert.deepEqual(accepted.filter(a=>a.seat===seat && a.window_id===window).map(a=>a.action),['end_speech']);
});

test('a speaker can send multiple messages per batch before its first public echo and still hand off after two batches',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const line='回执已经返回，回显稍后送达。';
    const held=[], writes=[];
    const nextWindow=[];
    const release=Promise.withResolvers();
    t.after(()=>release.resolve());
    let socket, window, speaker, feedback, submitFirst, allowEcho=false, handoff=false, handoffId, confirmed=false, speakerCalls=0;
    await forwardSocket(host,server.url,server.url,(m,route,upstream)=>{
        if(m.data?.text===line)socket=route;
        if(route===socket && m.data?.action && m.data.window_id===window){
            writes.push(m.data.action);
            // Leave the socket free to observe an accidental concurrent submission.
            if(writes.length===1){submitFirst=()=>upstream.send(JSON.stringify(m));return false;}
            if(m.data.action==='end_speech'){handoff=true;handoffId=m.request_id;}
        }
    },(m,route)=>{
        if(route===socket && handoff && m.request_id===handoffId && m.ok)confirmed=true;
        if(route===socket && handoff && m.event && m.window_id!==undefined && m.window_id!==window){
            nextWindow.push(m);return false;
        }
        // Preserve stream order while simulating a slow public echo.
        if(route===socket && !allowEcho && m.stream==='public' && m.events && (held.length || m.events.some(e=>e.text===line))){
            held.push(m);return false;
        }
    });
    await mockDecisions(context,async v=>{
        const option=name=>v.options.find(a=>a.tool===name);
        if(v.clock.phase==='sheriff_signup')return move(option('sheriff_candidacy'),{standing:v.private.seat<3});
        if(v.clock.phase==='sheriff_speech' && v.public.speaker===v.private.seat){
            if(!window || v.clock.window===window)speakerCalls++;
            if(!window){
                window=v.clock.window;
                speaker=v.private.seat;
                return [line,'第二条公开消息','第三条公开消息'].map(text=>move(option('speak'),{text}));
            }
            if(v.clock.window===window){
                if(!option('end_speak'))return mockMove(v);
                if(speakerCalls===2){
                    assert.equal(v.batchesRemaining.speak,1);
                    await release.promise;
                    return ['第二批第一条','第二批最后一条'].map(text=>move(option('speak'),{text}));
                }
                assert.ok(!option('speak') && !option('wait'));
                assert.equal(v.batchesRemaining.speak,0);
                assert.ok(!('end_speak' in v.batchesRemaining));
                feedback=v.feedback;
                return move(option('end_speak'));
            }
        }
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-repeat-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor({timeout:45000});
    for(let i=0;i<200 && !submitFirst;i++)await delay(40);
    await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.deepEqual(writes,['game_chat'],'only one command may be in flight on this seat');
    submitFirst();
    for(let i=0;i<200 && (!held.length || writes.length<2);i++)await delay(40);
    assert.ok(held.length && writes.length>=2,'the second message was sent before the first echo arrived');
    allowEcho=true; for(const event of held)socket.send(JSON.stringify(event));
    const record=await waitForDecision(host,{window,seat:speaker,tool:'speak',state:'success'});
    assert.deepEqual(record.steps.map(s=>[s.tool,s.state]),Array(3).fill(['speak','success']));
    assert.deepEqual(writes,Array(3).fill('game_chat'));
    release.resolve();
    for(let i=0;i<300 && !(confirmed && nextWindow.length);i++)await delay(40);
    assert.ok(confirmed && nextWindow.length,JSON.stringify({speakerCalls,writes,confirmed,nextWindow:nextWindow.length}));
    await delay(200);
    assert.equal(speakerCalls,3,'a confirmed handoff closes the old menu even before the next snapshot');
    assert.deepEqual(writes,[...Array(5).fill('game_chat'),'end_speech']);
    assert.deepEqual(feedback.steps.map(step=>step.state),['success','success']);
    handoff=false;for(const m of nextWindow)socket.send(JSON.stringify(m));
});

test('queued seats report expiry or see updated candidates after a shared key cooldown',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.clock.install();
    const cooldownMs=15000;
    const first=Promise.withResolvers(), queued=Promise.withResolvers(), release=Promise.withResolvers();
    const permits=Array.from({length:6},()=>Promise.withResolvers());
    let queuedRoute, queuedHand, expiringRoute, expiringHand, limited=false, expiringSeatRequested=false, expired=false;
    const clocks=new Map();
    const updated=Promise.withResolvers(), changedForFirst=Promise.withResolvers(), versions=new Map(), signupVersions=new Map();
    const declarations=[];
    t.after(()=>[release,...permits].forEach(gate=>gate.resolve()));
    await forwardSocket(host,server.url,server.url,undefined,async (m,route)=>{
        if(['room_snapshot','calibration'].includes(m.event)){
            if(!clocks.has(route) || BigInt(m.version)>=BigInt(clocks.get(route).version))clocks.set(route,m);
            if(expired && route===expiringRoute && m.window_id===expiringHand.window_id){
                route.send(JSON.stringify({...m,remaining_ms:0}));return false;
            }
        }
        if(m.event==='room_snapshot' && m.current_game?.phase==='sheriff_signup')signupVersions.set(route,m.version);
        if(m.event==='private_snapshot' && signupVersions.get(route)===m.version && m.current_game){
            if(m.current_game.seat===5){expiringRoute=route;expiringHand=m;}
            await permits[m.current_game.seat].promise;
        }
        if(m.event==='room_snapshot' && m.current_game?.candidates.includes(4))versions.set(route,m.version);
        if(m.event==='private_snapshot' && m.current_game?.seat===0 && versions.get(route)===m.version)
            changedForFirst.resolve();
        if(m.event==='private_snapshot' && m.current_game?.seat===0 && signupVersions.get(route)===m.version){
            const declared=m.current_game.submitted.find(a=>a.action==='sheriff_candidacy');
            if(declared && declarations.at(-1)!==declared.standing)declarations.push(declared.standing);
        }
        if(m.event==='private_snapshot' && m.current_game?.seat===3 && versions.get(route)===m.version){
            queuedRoute=route; queuedHand=m; updated.resolve();
        }
    });
    await mockDecisions(context,async (view,route)=>{
        const signup=view.options.find(a=>a.action==='sheriff_candidacy');
        if(!signup)return skipNight(view) ?? mockMove(view);
        const seat=view.private.seat;
        if(seat===0)first.resolve(view);
        if(seat===1 && !limited){
            limited=true;
            await route.fulfill({status:429,headers:{'Retry-After':String(cooldownMs/1000),
                'Access-Control-Expose-Headers':'Retry-After'},json:{error:{message:'offline limit'}}});
            return;
        }
        if(seat===3)queued.resolve(view);
        if(seat===5)expiringSeatRequested=true;
        if(seat===0 || seat===1)await release.promise;
        return move(signup,{standing:seat===4 || (seat===0 && view.public.candidates.includes(4))});
    });
    for(let n=0;n<6;n++){
        await addSeat(host,n,'deepseek',n===4?'offline-independent':'offline-shared');
    }
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    // The signup is held by the private snapshot gates. Let night submissions open it on the server.
    await host.locator('.live-phase[data-phase="sheriff_signup"]').waitFor({timeout:45000});
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    // Hold an in-flight declaration while a 429 queues later seats on the same key.
    permits[0].resolve();
    const {clock}=await first.promise;
    permits[1].resolve();
    const limit=await waitForDecision(host,{window:clock.window,seat:1,outcome:'限流或额度不足'});
    assert.equal(limit.result.retryAfterMs,cooldownMs);
    for(const n of [3,5]){
        permits[n].resolve();
        await botRow(host,n).getByRole('status').filter({hasText:'排队'}).waitFor();
    }
    expired=true;
    expiringRoute.send(JSON.stringify({...expiringHand,event:'calibration',version:clocks.get(expiringRoute).version,remaining_ms:0}));
    await botRow(host,5).getByRole('status').filter({hasText:'排队超时'}).waitFor();
    const entry=await waitForDecision(host,{window:expiringHand.window_id,seat:5});
    assert.equal(entry.outcome,'排队超时');
    assert.deepEqual(entry.result,{ok:false,reason:'timeout',detail:'排队超时'});
    assert.equal(entry.input,null);
    assert.ok(entry.queuedMs>0 && entry.queuedMs===entry.elapsedMs);
    permits[4].resolve();
    await Promise.all([updated.promise,changedForFirst.promise]);
    queuedRoute.send(JSON.stringify({...queuedHand,event:'calibration',remaining_ms:cooldownMs+8000}));
    await host.evaluate(()=>new Promise(requestAnimationFrame));
    await host.clock.fastForward(cooldownMs);
    const request=await queued.promise;
    release.resolve();
    assert.equal(expiringSeatRequested,false);
    assert.ok(request.clock.remainingMs>0 && request.clock.remainingMs<=8000);
    assert.ok(['append_note','recall'].every(tool=>request.options.some(a=>a.tool===tool)));
    assert.ok(request.public.candidates.includes(4),'the first paid prompt must include the signup received in the queue');
    for(let i=0;i<100 && !declarations.length;i++)await delay(50);
    assert.deepEqual(declarations,[false],'the paid declaration stands after the candidate list changes');
});

for(const {timing,lateChange,pendingVote,onTime,slowDispatch} of [
    {timing:'with time for a replacement',onTime:true},
    {timing:'Worker startup crosses the retry cutoff'},
    {timing:'the final Worker dispatch message crosses the cutoff',slowDispatch:true},
    {timing:'the candidate leaves after the cutoff',lateChange:true},
    {timing:'the original ballot is awaiting its receipt',lateChange:true,pendingVote:true},
]) test('a changed ballot obeys the dispatch cutoff '+timing,{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const first=Promise.withResolvers(), release=Promise.withResolvers(), changed=Promise.withResolvers(), prompts=[];
    t.after(()=>release.resolve());
    let socket, hand, windowId, shortUntil;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===3){
            socket=route;hand=m;
            if(m.window_id===windowId && m.actions.some(a=>a.action==='vote' && !a.candidates.includes(2)))changed.resolve();
        }
        if(shortUntil && route===socket && m.window_id===windowId && ['calibration','room_snapshot'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:Math.max(0,shortUntil-Date.now())}));return false;
        }
    },(m,route)=>{
        if(pendingVote && route===socket && m.data?.action==='vote' && m.data.target===2){first.resolve();return false;}
    });
    await host.evaluate(slowDispatch=>{
        const send=Worker.prototype.postMessage;
        let replacement;
        Worker.prototype.postMessage=function(message,...args){
            if(message.dispatch && this===replacement && slowDispatch){
                window.releaseLateDispatch=()=>send.call(this,message,...args);
                window.dispatchBy=message.dispatchBy;
                return;
            }
            if(message.kind==='decision' && !window.releaseReplacement){
                const v=JSON.parse(message.observation);
                if(v.private.seat===3 && v.clock.phase==='sheriff_vote' && !v.public.vote.candidates.includes(2)){
                    replacement=this;
                    window.releaseReplacement=()=>send.call(this,message,...args);
                    return;
                }
            }
            return send.call(this,message,...args);
        };
    },!!slowDispatch);
    if(onTime)await host.evaluate(()=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
            const req=put.call(this,value,...args);
            if(this.name==='notebooks' && value.notes.some(n=>n.text==='原票判断')){
                req.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    window.releaseOriginalNote=()=>req.dispatchEvent(new Event('success'));
                },{once:true});
            }
            return req;
        };
    });
    await mockDecisions(context,async v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.private.seat===3 && v.clock.phase==='sheriff_vote'){
            prompts.push(v);
            if(prompts.length===1){
                windowId=v.clock.window;
                if(!pendingVote){first.resolve();await release.promise;}
                if(onTime)return [{tool:'vote',args:{target:2}},{tool:'append_note',args:{text:'原票判断'}}];
                return {tool:'vote',args:{target:2}};
            }
            return {tool:'vote',args:{target:0}};
        }
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-ballot-replace-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await first.promise;
    async function shorten(ms=7000){
        shortUntil=Date.now()+ms;socket.send(JSON.stringify({...hand,event:'calibration',remaining_ms:ms}));
        await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    }
    if(lateChange)await shorten();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await openSeat(host,2);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    await changed.promise;
    await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    if(onTime)await shorten(12000);
    release.resolve();
    if(!lateChange){
        await host.waitForFunction(()=>!!window.releaseReplacement,undefined,{timeout:5000});
        if(!onTime)await shorten(slowDispatch?10000:7000);
        await host.evaluate(()=>window.releaseReplacement());
        if(slowDispatch){
            await host.waitForFunction(()=>window.releaseLateDispatch && performance.timeOrigin+performance.now()>=window.dispatchBy);
            await host.evaluate(()=>window.releaseLateDispatch());
            await host.waitForFunction(({win,user})=>Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:requests:') &&
                JSON.parse(k.slice('lycan:host:requests:'.length))[2]===user).map(k=>JSON.parse(sessionStorage[k]))
                .some(s=>s.window===win && s.count===1),{win:windowId,user:hand.user_id});
        }
    }
    const votes=()=>accepted.filter(a=>a.seat===3 && a.window_id===windowId && a.action==='vote');
    if(onTime){
        for(let i=0;i<100 && !votes().length;i++)await delay(40);
        assert.deepEqual(votes().map(a=>a.target),[0]);
        assert.ok(!prompts[1].public.vote.candidates.includes(2) && prompts[1].clock.remainingMs>8000);
        const recorded=await waitForDecision(host,{window:windowId,seat:3,tool:'vote',state:'success'});
        assert.equal(recorded.requestPurpose,'replacement');
        assert.equal(prompts[1].noteStatus,'保存中');
        await host.evaluate(()=>window.releaseOriginalNote());
        const original=await waitForDecision(host,{window:windowId,seat:3,tool:'append_note',state:'success'});
        assert.deepEqual(original.steps.map(s=>s.state),['success','expired']);
    } else if(lateChange){
        const feedback=await host.waitForFunction(win=>Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:batch:'))
            .map(k=>JSON.parse(sessionStorage[k])).find(f=>f.window===win && f.steps?.some(s=>s.tool==='vote' && s.args.target===2 &&
                ['unconfirmed','failed'].includes(s.state))),windowId).then(handle=>handle.jsonValue());
        if(pendingVote)assert.match(feedback.steps[0].nextAction,/目标 2 号已失效/);
        assert.equal(await host.evaluate(()=>!!window.releaseReplacement),false);
    }
    assert.deepEqual(votes().map(a=>a.target),onTime?[0]:[]);
    assert.equal(prompts.length,onTime?2:1);
    assert.ok(prompts[0].public.vote.candidates.includes(2));
});

for(const purpose of ['first','reserved']) test('a voter retains its '+purpose+' unpaid request when candidates change in the final eight seconds',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let windowId, socket, shorten=false;
    const changed=Promise.withResolvers(), prompts=[];
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===3)socket=route;
        if(!shorten || route!==socket || m.window_id!==windowId)return;
        if(['calibration','room_snapshot'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:7000}));return false;
        }
        if(m.actions?.some(a=>a.action==='vote' && !a.candidates.includes(2)))changed.resolve();
    });
    await host.evaluate(reserved=>{
        const send=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(!window.unpaidVoteWindow && message.kind==='decision'){
                const v=JSON.parse(message.observation);
                if(v.clock.phase==='sheriff_vote' && v.private.seat===3 &&
                    (!reserved || v.feedback?.steps?.some(s=>s.tool==='append_note' && s.state==='success'))){
                    window.unpaidVoteWindow=v.clock.window;
                    return;
                }
            }
            return send.call(this,message,...args);
        };
    },purpose==='reserved');
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.clock.phase==='sheriff_vote' && v.private.seat===3){
            prompts.push(v);
            if(purpose==='reserved' && prompts.length===1)return {tool:'append_note',args:{text:'核对警上候选人'}};
            if(purpose==='first')return [{tool:'recall',args:{query:'警选'}},{tool:'recall',args:{query:'2号'}},{tool:'vote',args:{target:0}}];
            return {tool:'vote',args:{target:0}};
        }
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-unpaid-ballot-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const captured=await host.waitForFunction(()=>window.unpaidVoteWindow);
    windowId=await captured.jsonValue();await captured.dispose();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await openSeat(host,2);
    await button(host,'退出房间').click();shorten=true;await button(host,'确认局中离房').click();
    await changed.promise;
    const votes=()=>accepted.filter(a=>a.window_id===windowId && a.seat===3 && a.action==='vote');
    for(let i=0;i<120 && !votes().length;i++)await delay(50);
    assert.equal(prompts.length,purpose==='reserved' ? 2 : 1);
    const ballot=prompts.at(-1);
    assert.ok(ballot.clock.remainingMs>0 && ballot.clock.remainingMs<=7000);
    assert.ok(!ballot.public.vote.candidates.includes(2));
    assert.deepEqual(ballot.options.map(a=>a.tool),purpose==='reserved'?['vote','append_note','update_note','delete_note','recall']:['vote','append_note','recall']);
    assert.deepEqual(votes().map(a=>a.target),[0]);
    const entry=await waitForDecision(host,{window:windowId,seat:3,tool:'vote',state:'success'});
    assert.equal(entry.requestPurpose,purpose);
    if(purpose==='first'){
        assert.deepEqual(entry.steps.map(s=>[s.tool,s.state]),[['recall','success'],['recall','success'],['vote','success']]);
        assert.deepEqual(entry.steps.slice(0,2).map(s=>s.value.query),['警选','2号']);
    }
});

test('a slow notebook crossing eight seconds preserves the vote reserved when the answer arrived',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const prompts=[];
    let socket,hand,windowId,short=false;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===3){socket=route;hand=m;}
        if(short && route===socket && m.window_id===windowId && ['calibration','room_snapshot'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:7000}));return false;
        }
    });
    await host.evaluate(()=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(book,...args){
            const req=put.call(this,book,...args);
            if(this.name==='notebooks' && book.notes.some(n=>n.text==='记下候选人再投票')){
                req.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    window.finishBallotNote=()=>req.dispatchEvent(new Event('success'));
                },{once:true});
            }
            return req;
        };
    });
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.private.seat!==3 || v.clock.phase!=='sheriff_vote')return skipNight(v) ?? mockMove(v);
        windowId=v.clock.window;prompts.push(v);
        if(prompts.length===1)return {tool:'append_note',args:{text:'记下候选人再投票'}};
        return {tool:'vote',args:{target:0}};
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-reserve-ballot-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>!!window.finishBallotNote);
    short=true;socket.send(JSON.stringify({...hand,event:'calibration',remaining_ms:7000}));
    const votes=()=>accepted.filter(a=>a.seat===3 && a.window_id===windowId && a.action==='vote');
    for(let i=0;i<100 && !votes().length;i++)await delay(40);
    assert.deepEqual(votes().map(a=>a.target),[0]);
    assert.equal(prompts.length,2);
    assert.ok(prompts[0].clock.remainingMs>8000 && prompts[1].clock.remainingMs<=7000);
    assert.equal(prompts[1].noteStatus,'保存中');
    const entry=await waitForDecision(host,{window:windowId,seat:3,tool:'vote',state:'success'});
    assert.equal(entry.requestPurpose,'reserved');
    await host.evaluate(()=>window.finishBallotNote());
    await waitForDecision(host,{window:windowId,seat:3,tool:'append_note',state:'success'});
});

for(const {title,expired=false,rehost=false,crossWindow=false,slow=false} of [
    {title:'a late third rejection cancels an unpaid correction and immediately abstains'},
    {title:'a late third rejection triggers abstention before the pending notebook receipt',slow:true},
    {title:'a late expired vote preserves notes without clearing earlier failures or retrying the vote',expired:true},
    {title:'a vote receipt after switching windows corrects one recording and leaves the new budget alone',expired:true,crossWindow:true},
    {title:'rehosting during a late vote correction preserves the recorded model request',expired:true,rehost:true},
    {title:'a rehosted pending notebook write keeps the late vote correction',expired:true,rehost:true,slow:true},
]) test(title,{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const submitted=Promise.withResolvers();
    let socket, hand, original, windowId, user, calls=0, sent=0;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===3){socket=route;hand=m;}
    },(m,route)=>{
        if(route!==socket || m.data?.action!=='vote' || m.data.target!==2)return;
        sent++;original=m;windowId=m.data.window_id;submitted.resolve();return false;
    });
    await host.evaluate(()=>{
        const send=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(message.kind==='decision'){
                const v=JSON.parse(message.observation);
                if(v.private.seat===3 && v.clock.phase==='sheriff_vote' && v.feedback?.steps?.some(s=>s.nextAction)){
                    return;
                }
            }
            return send.call(this,message,...args);
        };
    });
    await mockDecisions(context,async v=>{
        if(crossWindow && windowId && v.clock.window!==windowId)return;
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.clock.phase==='sheriff_vote' && v.private.seat===3){
            user=v.roster.find(p=>p.seat===3).user_id;
            if(++calls<3)return {tool:'vote',args:{target:'invalid'}};
            if(slow){
                await holdNoteReceipt(host);
                socket.send(JSON.stringify({...hand,event:'calibration',remaining_ms:7000}));
                await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
            }
            return [{tool:'vote',args:{target:2}},{tool:'append_note',args:{text:'核对迟到的投票回执'}}];
        }
        return skipNight(v) ?? mockMove(v);
    },{prompt_tokens:130,completion_tokens:17,total_tokens:147});
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-late-third-'+n,{remember:rehost && n===3});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await submitted.promise;
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await openSeat(host,2);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    const match={window:windowId,seat:3,tool:'vote'};
    const pending=await waitForDecision(host,{...match,state:'unconfirmed'});
    assert.equal(pending.steps[0].state,slow?'note_pending':'success');
    assert.deepEqual([pending.result.inputTokens,pending.result.outputTokens],[130,17]);
    let before;
    if(crossWindow){
        // The immediate successor may give only the sheriff an action. Speech starts a listening checkpoint for every seat.
        let next=windowId;
        do {
            await server.advance();
            await host.waitForFunction(win=>{
                const phase=document.querySelector('.live-phase');
                return phase && phase.dataset.window!==win;
            },next);
            next=await host.locator('.live-phase').getAttribute('data-window');
        } while(!['day_speech','tie_speech'].includes(await host.locator('.live-phase').getAttribute('data-phase')));
        before=await seatCheckpoint(host,user,next);
    }
    if(rehost)await host.evaluate(()=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
            const request=put.call(this,value,...args);
            if(this.name==='decisions' && value.steps?.some(step=>step.tool==='vote' && step.lateReceipt)){
                this.transaction.abort();
                window.correctionInterrupted=true;
            }
            return request;
        };
    });
    socket.send(JSON.stringify({op:original.op,request_id:original.request_id,ok:false,error:expired?'deadline_passed':'invalid_target'}));
    const votes=()=>accepted.filter(a=>a.window_id===windowId && a.seat===3 && a.action==='vote');
    if(expired){
        if(rehost){
            await host.waitForFunction(()=>window.correctionInterrupted);
            if(slow){
                const checkpoint=await seatCheckpoint(host,user,windowId);
                assert.deepEqual(checkpoint.pendingNotes[0].completed.map(s=>s.state),['note_pending','expired']);
            }
            await button(host,'关闭侧栏').click();
            await host.reload();
            await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
            await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
            await botRow(host,3).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
        }
        const finalStep=slow?{tool:'append_note',state:'success'}:{tool:'vote',state:'expired'};
        const corrected=await waitForDecision(host,{...match,batchId:pending.batchId,...finalStep});
        assert.deepEqual(corrected.steps.map(s=>s.state),['success','expired']);
        if(slow)assert.equal(corrected.steps[0].value.id,1);
        else assert.deepEqual(corrected.steps[0],pending.steps[0]);
        assert.equal(sent,1);
        assert.equal(corrected.copies,1);
        assert.deepEqual(corrected.decisionKey,pending.decisionKey);
        assert.equal(corrected.input,pending.input);
        if(crossWindow){
            const after=await seatCheckpoint(host,user,before.window);
            assert.deepEqual([after.window,after.count,after.failures,after.toolBatches],
                [before.window,before.count,before.failures,before.toolBatches]);
            assert.equal(after.failures,0);
        }
        assert.deepEqual(corrected.result,pending.result);
        assert.equal(corrected.steps[1].nextAction,undefined);
        assert.equal(corrected.outcome,'已过期');
        assert.equal(corrected.failures,2);
        assert.equal(calls,3);
        assert.deepEqual(votes(),[]);
        return;
    }
    for(let i=0;i<100 && !votes().length;i++)await delay(50);
    assert.equal(calls,3);
    assert.deepEqual(votes().map(a=>a.target),[null]);
    const corrected=await waitForDecision(host,{...match,batchId:pending.batchId,state:'failed'});
    assert.equal(corrected.steps[0].state,slow?'note_pending':'success');
    assert.deepEqual([corrected.priorFailures,corrected.failures,corrected.steps[1].lateReceipt.previous],[2,3,'unconfirmed']);
    if(slow){
        await host.evaluate(()=>window.releaseHeldNote());
        const settled=await waitForDecision(host,{...match,batchId:pending.batchId,tool:'append_note',state:'success'});
        assert.deepEqual(settled.steps[1],corrected.steps[1]);
        assert.deepEqual([settled.failures,settled.copies],[3,1]);
        assert.deepEqual(settled.decisionKey,pending.decisionKey);
        assert.deepEqual(votes().map(a=>a.target),[null]);
    }
});

test('a delayed notebook failure triggers the third failure fallback without another server event',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let socket, hand, win, calls=0;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===3){socket=route;hand=m;}
    });
    await mockDecisions(context,async v=>{
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==3)return;
        win=v.clock.window;
        if(++calls<3)return {tool:'sheriff_candidacy',args:{standing:'invalid'}};
        await host.evaluate(()=>{
            const put=IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put=function(...args){
                const req=put.apply(this,args);
                if(this.name==='notebooks'){
                    IDBObjectStore.prototype.put=put;
                    req.addEventListener('error',e=>{
                        e.stopImmediatePropagation();
                        window.releaseFailure=()=>req.dispatchEvent(new Event('error'));
                    },{once:true});
                    this.transaction.abort();
                }
                return req;
            };
        });
        socket.send(JSON.stringify({...hand,event:'calibration',remaining_ms:7000}));
        await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
        return [{tool:'append_note',args:{text:'仍在考虑'}},{tool:'recall',args:{query:'更早'}}];
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-note-failure-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>!!window.releaseFailure);
    const match={seat:3,window:win,tool:'append_note'};
    const pending=await waitForDecision(host,{...match,state:'note_pending'});
    assert.equal(pending.failures,2);
    await host.evaluate(()=>window.releaseFailure());
    const failed=await waitForDecision(host,{...match,state:'failed'});
    assert.deepEqual([failed.failures,failed.copies],[3,1]);
    const fallback=await waitForDecision(host,{...match,kind:'automatic',tool:'sheriff_candidacy',state:'success'});
    assert.match(fallback.reason,/连续失败 3 轮/);
    assert.deepEqual(accepted.filter(a=>a.seat===3 && a.window_id===win).map(a=>a.standing),[false]);
    assert.equal(calls,3);
});

test('a ballot rejected after its target leaves restores the vote batch for the next decision',{timeout:60000},async t=>{
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const host = await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const submitted = Promise.withResolvers(), correction = Promise.withResolvers(), resume = Promise.withResolvers();
    const nextOffer = Promise.withResolvers(), afterDelivery = Promise.withResolvers();
    t.after(() => resume.resolve());
    let socket, original, ballotCalls = 0;
    await forwardWithReceipts(host,server.url,(message,route,seat) => {
        if (message.event === 'private_snapshot' && seat === 3) socket = route;
    },(message,route) => {
        if (route !== socket || message.data?.action !== 'vote' || message.data.target !== 2) return;
        original = message;
        submitted.resolve();
        return false;
    });
    await mockDecisions(context,async view => {
        if (view.clock.phase === 'sheriff_signup') return {tool:'sheriff_candidacy',args:{standing:view.private.seat < 3}};
        if (view.clock.phase !== 'sheriff_vote' || view.private.seat !== 3) return skipNight(view) ?? mockMove(view);
        ballotCalls++;
        if (ballotCalls === 1) return {tool:'vote',args:{target:2}};
        if (ballotCalls === 2) {
            correction.resolve();
            await resume.promise;
            return {tool:'append_note',args:{text:'下一次只从仍在警上的候选人中选票'}};
        }
        if (ballotCalls === 3) {
            nextOffer.resolve(view);
            return {tool:'append_note',args:{text:'已收到上一票的核对结果'}};
        }
        afterDelivery.resolve(view);
        return {tool:'vote',args:{target:0}};
    });
    for (let n=0; n<6; n++) await addSeat(host,n,'deepseek','offline-late-ballot-quota-'+n);
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    await submitted.promise;
    await host.locator('#tool-handle').click();
    await host.locator('#tool-ai').click();
    await openSeat(host,2);
    await button(host,'退出房间').click();
    await button(host,'确认局中离房').click();
    await correction.promise;
    socket.send(JSON.stringify({op:original.op,request_id:original.request_id,ok:false,error:'invalid_target'}));
    await waitForDecision(host,{window:original.data.window_id,seat:3,tool:'vote',state:'failed'});
    resume.resolve();
    const view = await nextOffer.promise;
    assert.deepEqual({
        voteBatches:view.batchesRemaining.vote,
        receivedRejection:view.feedback.corrections?.some(step => step.window === original.data.window_id &&
            step.tool === 'vote' && step.state === 'failed' && step.lateReceipt?.code === 'invalid_target') ?? false,
    },{voteBatches:2,receivedRejection:true},'the next decision must receive the final rejection and both unused vote batches');
    assert.equal((await afterDelivery.promise).feedback.corrections,undefined);
});

test('same-window history recovery interrupts a recall without spending its batch',{timeout:60000},async t=>{
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const host = await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let socket, hand;
    await forwardWithReceipts(host,server.url,(message,route,seat) => {
        if (message.event === 'private_snapshot' && seat === 3) { socket = route; hand = message; }
    });
    await host.evaluate(() => {
        const getAll = IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll = function(...args) {
            const request = getAll.apply(this,args);
            if (this.name === 'snapshots' && window.holdRecall) {
                window.holdRecall = false;
                request.addEventListener('success',event => {
                    event.stopImmediatePropagation();
                    window.releaseRecall = () => request.dispatchEvent(new Event('success'));
                },{once:true});
            }
            return request;
        };
    });
    const views = [], finished = Promise.withResolvers();
    await mockDecisions(context,async view => {
        if (view.clock.phase === 'sheriff_signup') return {tool:'sheriff_candidacy',args:{standing:view.private.seat < 2}};
        if (view.clock.phase !== 'sheriff_vote' || view.private.seat !== 3) return skipNight(view) ?? mockMove(view);
        views.push(view);
        if (views.length === 1) await host.evaluate(() => { window.holdRecall = true; });
        if (views.length <= 2) return {tool:'recall',args:{query:'警选'}};
        finished.resolve();
        return {tool:'vote',args:{target:0}};
    });
    for (let n=0; n<6; n++) await addSeat(host,n,'deepseek','offline-recall-recovery-'+n);
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    await host.waitForFunction(() => !!window.releaseRecall);
    // A higher watermark with no events requests a history replay in the same voting window.
    socket.send(JSON.stringify({event:'event_batch',stream:'public',room_id:hand.room_id,game_id:hand.game_id,
        window_id:hand.window_id,version:hand.version,water:String(BigInt(hand.public_seq)+1n),events:[],truncated:false}));
    await waitForDecision(host,{window:hand.window_id,seat:3,tool:'recall',state:'failed'});
    await host.evaluate(() => window.releaseRecall());
    await finished.promise;
    assert.deepEqual(views.map(view => view.batchesRemaining.recall),[2,2,1]);
    assert.match(views[1].feedback.steps[0].detail,/同步/);
    assert.equal(views[2].feedback.steps[0].state,'success');
});

test('both signup choices survive a delayed snapshot, a changed candidate list and same-window rehosting',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const peer=Promise.withResolvers(), last=Promise.withResolvers();
    t.after(()=>{peer.resolve();last.resolve();});
    const routes=new Map(), held=[], views=[0,0];
    let hold=false, window;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot')routes.set(route,seat);
        if(hold && routes.get(route)===0 && ['room_snapshot','private_snapshot'].includes(m.event)){
            held.push([route,m]);return false;
        }
    },(m,route)=>{
        if(m.data?.action==='sheriff_candidacy' && routes.get(route)===0)hold=true;
    });
    await mockDecisions(context,async v=>{
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        window=v.clock.window;
        const seat=v.private.seat;
        if(seat<2)views[seat]++;
        if(seat===2)await peer.promise;
        if(seat===5)await last.promise;
        const declaration={tool:'sheriff_candidacy',args:{standing:seat===0 || seat===2}};
        return seat<2 ? [declaration,declaration,{tool:'sheriff_candidacy',args:{standing:!declaration.args.standing}}] : declaration;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-signup-'+n,{remember:n<2});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const signups=()=>accepted.filter(a=>a.action==='sheriff_candidacy' && a.window_id===window);
    for(let i=0;i<250 && signups().filter(a=>a.seat<2).length<2;i++)await delay(40);
    assert.deepEqual(signups().filter(a=>a.seat<2).map(a=>[a.seat,a.standing]).sort(),[[0,true],[1,false]]);
    await host.waitForFunction(win=>[0,1].every(seat=>Object.keys(sessionStorage)
        .filter(key=>key.startsWith('lycan:host:batch:')).map(key=>JSON.parse(sessionStorage.getItem(key)))
        .some(f=>f.window===win && f.steps?.length===3 && f.steps[0].args.standing===(seat===0) &&
            f.steps[0].state==='success' && f.steps[1].state==='success' && f.steps[2].state==='skipped' &&
            f.steps[2].detail===(seat===0?'已保留上警选择':'已保留不上警选择'))),window);
    peer.resolve();
    for(let i=0;i<100 && !held.some(([,m])=>m.current_game?.candidates?.includes(2));i++)await delay(40);
    assert.ok(held.some(([,m])=>m.current_game?.candidates?.includes(2)));
    hold=false;for(const [route,m] of held)route.send(JSON.stringify(m));
    await host.reload();await host.locator('.live-phase[data-window="'+window+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    for(const n of [0,1])await botRow(host,n).getByRole('checkbox').check();
    await button(host,'拉入当前房间').click();
    for(const n of [0,1])await botRow(host,n).getByRole('status').filter({hasText:n+' 号席'}).waitFor();
    await delay(300);
    assert.deepEqual(views,[1,1]);
    assert.equal(signups().filter(a=>a.seat<2).length,2);
});

function discuss(v){
    const faction=v.options.find(a=>a.channel==='faction');
    const attack=v.options.find(a=>a.skill==='wolf_attack');
    const peers=raw(v).filter(e=>e.channel==='faction' && e.seat!==v.private.seat && e.window_id===v.clock.window);
    const rejected=v.feedback?.steps?.find(s=>s.tool==='faction_chat' && s.state==='failed');
    if(faction && rejected && v.feedback.window===v.clock.window)return move(faction,rejected.args);
    if(faction && attack){
        const targets=attack.candidates.filter(n=>n!==null && n!==v.private.seat && !v.private.mutual_wolves.includes(n));
        const leader=Math.min(v.private.seat,...v.private.mutual_wolves);
        const proposal=peers.find(e=>e.text.startsWith('提议'));
        const reply=peers.find(e=>e.text.startsWith('改刀'));
        if(reply)return [move(faction,{text:'接受'+reply.text}),move(attack,{targets:[Number(reply.text.match(/\d+/)[0])]})];
        if(proposal)return [move(faction,{text:'改刀 '+targets.at(-1)+' 号，先留前一位听发言。'}),move(attack,{targets:[targets.at(-1)]})];
        const wait=move(v.options.find(a=>a.tool==='wait'));
        return v.private.seat===leader ? [move(faction,{text:'提议 '+targets[0]+' 号，先看这个刀口。'}), wait] : wait;
    }
    if(attack){
        if(raw(v).some(e=>e.channel==='faction' && e.window_id===v.clock.window && e.text?.startsWith('提议')) &&
            !raw(v).some(e=>e.channel==='faction' && e.window_id===v.clock.window && e.text?.startsWith('改刀')))
            return move(v.options.find(a=>a.tool==='wait'));
        const advice=raw(v).filter(e=>e.channel==='faction' && e.window_id===v.clock.window).find(e=>e.text.startsWith('改刀'));
        if(advice) return move(attack,{targets:[Number(advice.text.match(/\d+/)[0])]});
    }
    return mockMove(v);
}
test('two wolves negotiate a different attack, and a campaigning AI withdraws after hearing the next candidate',{timeout:140000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), views=[];
    let firstSpeaker, secondSpeaker;
    const opening='我上警，希望大家核对我的判断（尤其是警上的发言）。';
    const challenge='我质疑第一位在 seq20 的判断，请解释。（私记：明天核对警徽票。）';
    let recallingWolf;
    await mockDecisions(context,async v=>{
        views.push(v); trace.lastActivity=Date.now();
        const opt=name=>v.options.find(o=>o.action===name);
        if(v.options.some(a=>a.skill==='wolf_attack') && v.clock.night===1 && recallingWolf===undefined && opt('recall')){
            recallingWolf=v.private.seat;
            return move(opt('recall'),{query:'窗口'+v.clock.window});
        }
        const candidacy=opt('sheriff_candidacy'), speech=v.options.find(a=>a.channel==='game');
        if(v.clock.phase==='sheriff_signup' && candidacy)return move(candidacy,{standing:v.private.seat<3});
        if(v.clock.phase==='sheriff_vote' && opt('vote') && opt('recall') && !v.recallPage)
            return move(opt('recall'),{query:'警选'});
        if(v.clock.phase==='sheriff_speech'){
            if(firstSpeaker===undefined)firstSpeaker=v.public.speaker;
            if(speech && !raw(v).some(e=>e.channel==='game' && e.seat===v.private.seat && [opening,challenge].includes(e.text))){
                if(v.private.seat!==firstSpeaker)secondSpeaker??=v.private.seat;
                return move(speech,{text:v.private.seat===firstSpeaker ? opening : v.private.seat===secondSpeaker ? challenge : '我也想听解释。'});
            }
            if(v.private.seat===firstSpeaker && candidacy && raw(v).some(e=>e.text===challenge))return move(candidacy,{standing:false});
            if(opt('end_speech') && v.private.seat!==firstSpeaker)await delay(350);
        }
        return discuss(v);
    });
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-team-'+n%2);
    // Both rejected writes leave the original server opportunity open for the same seat.
    await host.evaluate(()=>{
        const send=WebSocket.prototype.send;
        let rejectedReply=false, rejectedDecline=false;
        WebSocket.prototype.send=function(payload){
            const request=JSON.parse(payload);
            if(!rejectedReply && request.data?.action==='game_chat' && request.data.text.startsWith('改刀')){
                rejectedReply=true;
                request.data.text='';
            }else if(!rejectedDecline && request.data?.action==='sheriff_candidacy' && request.data.standing===false){
                rejectedDecline=true;
                request.data.standing='invalid';
            }else{
                return send.call(this,payload);
            }
            if(rejectedReply && rejectedDecline)WebSocket.prototype.send=send;
            return send.call(this,JSON.stringify(request));
        };
    });
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await host.locator('.live-phase').waitFor();
    assert.equal(await finishBoard(host,server,trace,()=>trace.step==='wolves' && trace.night===1 &&
        Date.now()-trace.lastWindow<14500 && trace.accepted.filter(a=>a.window_id===trace.window && a.skill==='wolf_attack').length<2),'victory');
    const log=trace.accepted;
    assert.ok(views.some(v=>lastRecall(v)?.snapshots?.some(frame=>frame.removed?.includes(firstSpeaker))),
        'a voter can recall the observed candidate removal in the same campaign');
    assert.ok(views.some(v=>v.private.seat===recallingWolf && v.clock.night===1 && v.options.some(a=>a.skill==='wolf_attack') && lastRecall(v)?.entries.length),
        'the wolf can use the recalled history to speak before casting its ballot');
    const nightTalk = views.find(v => v.options.some(a=>a.skill==='wolf_attack') && v.options.some(a => a.channel === 'faction'));
    assert.ok(nightTalk.options.some(a=>a.tool==='faction_chat'));
    assert.match(nightTalk.options.find(a => a.channel === 'faction').task, /只谈刀口.*白天.*调整/);
    assert.ok(nightTalk.wolfTactics.some(tactic => tactic.includes('冲锋')));
    assert.ok(views.filter(v => v.private.faction !== 2).every(v => !v.wolfTactics));
    for(const [speaker,text] of [[firstSpeaker,opening],[secondSpeaker,challenge]]){
        assert.equal(log.filter(a=>a.action==='game_chat' && a.text===text).length,1);
        assert.ok(views.some(v=>v.private.seat!==speaker && raw(v).some(e=>e.channel==='game' && e.text===text)));
    }
    const speechView=views.find(v=>v.options.some(o=>o.channel==='game'));
    assert.match(speechView.evidenceGuide,/仅用于本人回查/);
    // The receipt search keyword is quoted so the model can recall it verbatim.
    assert.doesNotMatch(speechView.evidenceGuide.replace('「受赠」','受赠'),/\d+\s*号|「[^」]+」/);
    assert.match(speechView.options.find(o=>o.channel==='game').task,/频道里的玩家/);
    const eligible=[...trace.electionVoters].map(([window,seats])=>({window,seats:[...seats]}));
    assert.equal(verifyCampaign(log,eligible).withdrawn,firstSpeaker);
    const signup=log.filter(a=>a.phase==='sheriff_signup' && a.standing);
    assert.deepEqual([...new Set(signup.map(a=>a.seat))].sort(),[0,1,2]);
    const declined=trace.rejected.find(a=>a.action==='sheriff_candidacy' && a.standing==='invalid');
    assert.ok(declined && log.some(a=>a.action===declined.action && a.seat===declined.seat &&
        a.window_id===declined.window_id && a.standing===false),'the rejected declaration can be corrected before signup closes');
    const withdrawal=log.find(a=>a.phase==='sheriff_speech' && a.seat===firstSpeaker && a.standing===false);
    assert.ok(withdrawal && log.some(a=>a.seat===firstSpeaker && a.phase==='sheriff_speech' && a.action==='end_speech'));
    assert.ok(views.some(v=>v.clock.phase==='sheriff_vote' && !v.public.candidates.includes(firstSpeaker) && v.options.some(a=>a.action==='vote')));
    assert.ok(!views.some(v=>v.clock.phase==='sheriff_vote' && v.private.seat===firstSpeaker && v.options.some(a=>a.action==='vote')));
    const first=log.find(a=>a.text?.startsWith('提议')), response=log.find(a=>a.text?.startsWith('改刀'));
    assert.ok(first && response && first.seat!==response.seat && first.window_id===response.window_id,
        JSON.stringify(views.filter(v=>v.clock.step==='wolves' && v.private.role==='werewolf' && v.clock.night===1).map(v=>({
            seat:v.private.seat,remaining:v.clock.remainingMs,seen:raw(v).filter(e=>e.channel==='faction').map(e=>e.text),choices:v.options.map(a=>a.key),targets:v.options.find(a=>a.skill==='wolf_attack')?.candidates}))));
    assert.notEqual(first.text.match(/\d+/)[0],response.text.match(/\d+/)[0]);
    assert.ok(trace.rejected.some(a=>a.action==='game_chat' && a.window_id===response.window_id &&
        a.seat===response.seat && a.text===''),'the same wolf can correct its rejected reply to the same proposal');
    assert.ok(views.some(v=>v.private.seat===response.seat && raw(v).some(e=>e.text===first.text)));
    assert.ok(views.some(v=>v.private.seat===first.seat && raw(v).some(e=>e.text===response.text)));
    const attacks=log.filter(a=>a.window_id===first.window_id && a.skill==='wolf_attack');
    assert.equal(new Set(attacks.map(a=>a.seat)).size,2);
    // The responder's rejected chat must not hold up its ballot. Only that chat needs correction.
    assert.deepEqual(attacks.map(a=>a.seat),[response.seat,first.seat]);
    assert.ok(log.indexOf(first)<log.indexOf(attacks[0]) && log.indexOf(attacks[0])<log.indexOf(response) &&
        log.indexOf(response)<log.indexOf(attacks[1]));
    const retry=views.find(v=>v.private.seat===response.seat && v.clock.window===first.window_id &&
        v.feedback?.steps?.some(s=>s.tool==='faction_chat' && s.state==='failed'));
    assert.deepEqual(retry.feedback.steps.map(s=>s.state),['failed','success']);
    assert.ok(!retry.options.some(a=>a.skill==='wolf_attack'));
    assert.ok(attacks.every(a=>a.targets[0]===Number(response.text.match(/\d+/)[0])));
    for(const v of views.filter(v=>v.private.faction!==2)) assert.ok(!JSON.stringify(v).includes(first.text) && !JSON.stringify(v).includes(response.text));
    assert.equal(await host.locator('[data-chat-tab="faction"]').count(),0);
});

test('a human wolf receives the AI response and the AI casts its own attack without a further reply',{timeout:360000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), sampled=[];
    const message='提议 2 号，我想商量今晚的刀口。';
    const followUp='我核对了之前的提议。';
    await mockDecisions(context,v=>{
        trace.lastActivity=Date.now();
        const faction=v.options.find(a=>a.channel==='faction');
        if(v.private.role==='werewolf')sampled.push([v.clock.step,v.options.map(o=>o.key),raw(v).filter(e=>e.channel==='faction').map(e=>e.text)]);
        if(faction && v.clock.step==='wolves'){
            if (!raw(v).some(e=>e.text===message)) return move(v.options.find(a=>a.tool==='wait'));
            const attack=v.options.find(a=>a.skill==='wolf_attack');
            if(!attack){
                assert.equal(v.recallPage.query,message);
                assert.partialDeepStrictEqual(v.batchesRemaining,{faction_chat:1,recall:1});
                return move(faction,{text:followUp});
            }
            return [{tool:'recall',args:{query:message}},move(faction,{text:'收到你对 2 号的提议，我会独立投刀。'}),
                move(attack,{targets:attack.candidates.slice(0,1)})];
        }
        return mockMove(v);
    });
    const host=await selectDeal(context,origin,server,trace,{spectate:false,sheriff:false,credentials:()=>({provider:'deepseek',key:'fake-room-key'}),accept:roles=>roles.get(0)==='werewolf'});
    for(let i=0;i<10 && !await host.locator('[data-chat-tab="faction"]').count();i++){await server.advance();await delay(100);}
    await openChat(host);
    await host.locator('[data-chat-tab="faction"]').click();
    await host.getByLabel('发言内容').fill(message);await button(host,'发送发言').click();
    try {await host.locator('.chat-history').getByText('收到你对 2 号的提议，我会独立投刀。',{exact:true}).waitFor();}
    catch {throw new Error('Human/AI transcript '+JSON.stringify({sampled,accepted:trace.accepted}));}
    for(let i=0;i<100 && !trace.accepted.some(a=>a.skill==='wolf_attack');i++)await delay(80);
    const cast=trace.accepted.find(a=>a.skill==='wolf_attack');
    assert.ok(cast && cast.seat!==0 && cast.targets.length===1);
    assert.equal(trace.accepted.filter(a=>a.text==='收到你对 2 号的提议，我会独立投刀。').length,1);
    await host.locator('.chat-history').getByText(followUp,{exact:true}).waitFor();
});

for(const invalid of [false,true]) test('wolves in the final eight seconds can attack after a standalone message and '+
    (invalid?'stop after a rejected attack in the same batch':'include a valid attack with chat'),{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const views=[], accepted=[], seats=new Map(), sent=new Map();
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await host.evaluate(()=>{
        const get=IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get=function(...args){
            const request=get.apply(this,args);
            if(this.name==='notebooks')request.addEventListener('success',event=>event.stopImmediatePropagation());
            return request;
        };
    });
    let window;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(!sent.has(route))sent.set(route,new Map());
        if(m.data?.action)sent.get(route).set(m.request_id,{...m.data,seat:seats.get(route)});
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)seats.set(route,m.current_game.seat);
        const write=sent.get(route)?.get(m.request_id);
        if(m.ok && write)accepted.push(write);
        if(m.event==='room_snapshot' && m.current_game?.night_step==='wolves')window=m.window_id;
        if(window && m.window_id===window && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:8000}));return false;
        }
    });
    await mockDecisions(context,v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(!attack)return skipNight(v) ?? mockMove(v);
        views.push(v);
        const chat={tool:'faction_chat',args:{text:'本次决定一起投刀。'}};
        const ballot=move(attack,{targets:attack.candidates.slice(0,1)});
        if(v.private.seat===views[0].private.seat){
            if(!invalid)return [ballot,chat];
            if(!v.feedback?.steps?.some(s=>s.tool==='faction_chat' && s.state==='success'))
                return [move(attack,{targets:[-1]}),chat];
            assert.match(v.feedback.steps.find(s=>s.tool===attack.tool && s.state==='failed').detail,/targets.*-1/);
            return ballot;
        }
        return v.feedback?.steps?.some(s=>s.tool==='faction_chat' && s.state==='success') ? ballot : chat;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-last-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    for(let i=0;i<150 && accepted.filter(a=>a.window_id===window && a.action==='use_skill').length<(invalid?1:2);i++)await delay(50);
    if(invalid)await host.waitForFunction(win=>Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:batch:'))
        .map(k=>JSON.parse(sessionStorage[k])).some(f=>f.window===win && f.steps?.some(s=>s.state==='failed' && s.detail.includes('-1'))),window);
    assert.equal(views.length,3);
    assert.equal(new Set(views.map(v=>v.private.seat)).size,2);
    for(const v of views){
        assert.ok(v.clock.remainingMs<=8000);
        assert.equal(v.noteStatus,'加载中');
        assert.ok(['recall','wait'].every(tool=>v.options.some(a=>a.tool===tool)));
        assert.ok(!v.options.some(a=>['append_note','update_note','delete_note'].includes(a.tool)));
        assert.deepEqual(accepted.filter(a=>a.seat===v.private.seat && a.window_id===window).map(a=>a.action),
            invalid && v.private.seat===views[0].private.seat?['game_chat']:['game_chat','use_skill']);
    }
});

for(const slow of [false,true]) test(slow
    ? 'a waiting wolf wakes at sixteen seconds while the first notebook receipt is still pending'
    : 'a second late wait with a failed private message falls back without repeating inference',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    if(slow)await holdNoteReceipt(host);
    const views=[];
    let actor,win;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(m.event==='room_snapshot' && m.current_game?.night_step==='wolves')win=m.window_id;
        if(win && m.window_id===win && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:slow?16000:7000}));return false;
        }
    });
    await mockDecisions(context,v=>{
        if(!v.options.some(a=>a.skill==='wolf_attack'))return skipNight(v) ?? mockMove(v);
        actor??=v.private.seat;
        if(v.private.seat!==actor)return;
        views.push(v);
        const wait={tool:'wait',args:{}};
        const note={tool:'append_note',args:{text:'队友没有发言'}};
        if(slow && views.length===1)return [wait,note];
        if(!slow && views.length===2)return [wait,{tool:'faction_chat',args:{text:''}},note];
        return wait;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-repeat-wait-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    for(let i=0;i<120 && !accepted.some(a=>a.seat===actor && a.window_id===win && a.action==='pass');i++)await delay(40);
    assert.equal(views.length,2);
    assert.ok(views.every(v=>v.clock.remainingMs<=(slow?16000:7000) && v.options.some(a=>a.tool==='wait')));
    if(slow){
        assert.equal(views[1].noteStatus,'保存中');
        assert.ok(views[1].clock.remainingMs>8000);
        await host.waitForFunction(()=>!!window.releaseHeldNote);
        await host.evaluate(()=>window.releaseHeldNote());
    }
    const saved=await waitForDecision(host,{window:win,seat:actor,tool:'append_note',state:'success'});
    if(!slow){
        assert.ok(views[1].options.some(a=>a.tool==='faction_chat'));
        assert.deepEqual(saved.steps.map(s=>[s.tool,s.state]),[
            ['append_note','success'],['faction_chat','failed'],['wait','success']]);
        assert.equal(saved.failures,0);
    }
    const fallback=await waitForDecision(host,{window:win,seat:actor,kind:'automatic',tool:'pass',state:'success'});
    assert.match(fallback.reason,/等待/);
});

for(const writing of [false,true]) test(writing
    ? 'a teammate ballot wakes a waiting wolf before its notebook receipt arrives'
    : 'waiting wolves act on a silent deadline and a ballot delivered during inference',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    if(writing)await holdNoteReceipt(host);
    const held=Promise.withResolvers(), started=Promise.withResolvers(), sockets=new Map(), views=new Map();
    const writes=[], pending=new Map();
    let leader, peer, window;
    const deadlines=new Map();
    t.after(()=>held.resolve());
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(!m.data?.action || m.data.window_id!==window)return;
        if(!pending.has(route))pending.set(route,new Map());
        pending.get(route).set(m.request_id,m.data);
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)sockets.set(m.current_game.seat,{route,hand:m});
        const action=pending.get(route)?.get(m.request_id);
        if(m.ok && action)writes.push(action);
        if(deadlines.has(route) && m.window_id===window && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:Math.max(0,deadlines.get(route)-Date.now())}));return false;
        }
    });
    await mockDecisions(context,async v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(!attack || v.clock.night!==1){
            const wait=v.options.find(a=>a.tool==='wait');
            if(v.clock.step==='wolves' && wait)return move(wait);
            return skipNight(v) ?? mockMove(v);
        }
        const seat=v.private.seat;
        const prompts=views.get(seat) ?? [];
        prompts.push(v); views.set(seat,prompts);
        leader=Math.min(seat,...v.private.mutual_wolves);
        peer=Math.max(seat,...v.private.mutual_wolves);
        window=v.clock.window;
        if(prompts.length===1){
            const wait=move(v.options.find(a=>a.tool==='wait'));
            if(seat===leader){
                started.resolve();
                if(writing)return [wait,{tool:'append_note',args:{text:'等队友投票'}}];
                await held.promise;
            }
            return wait;
        }
        return move(attack,{targets:[v.private.wolf_attack_votes[0]?.target ??
            attack.candidates.find(n=>n!==seat && !v.private.mutual_wolves.includes(n))]});
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-wait-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await started.promise;
    if(writing)await host.waitForFunction(()=>!!window.releaseHeldNote);
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,peer).getByRole('status').filter({hasText:'等待新事件'}).waitFor();
    function calibrate(seat,remaining_ms){
        const {route,hand}=sockets.get(seat);
        deadlines.set(route,Date.now()+remaining_ms);
        route.send(JSON.stringify({...hand,event:'calibration',remaining_ms}));
    }
    calibrate(peer,17000);
    // Confirm that the leader received the snapshot while the first reply or note receipt is held.
    let votes;
    for(let i=0;i<100 && !votes;i++){
        votes=await host.evaluate(async ({leader,window})=>{
            const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
            try {
                const rows=await new Promise(ok=>{const r=db.transaction('snapshots').objectStore('snapshots').getAll();r.onsuccess=()=>ok(r.result);});
                return rows.find(p=>p.room.window_id===window && p.self.current_game?.seat===leader &&
                    p.self.current_game.wolf_attack_votes?.length)?.self.current_game.wolf_attack_votes;
            } finally {db.close();}
        },{leader,window});
        if(!votes)await delay(50);
    }
    assert.equal(votes?.[0].seat,peer,JSON.stringify({writes,prompts:views.get(peer).map(v=>[v.clock.remainingMs,v.options.map(a=>a.tool)])}));
    assert.ok(views.get(peer)[1].options.some(a=>a.tool==='wait'));
    if(!writing){
        calibrate(leader,7000);
        await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
        held.resolve();
    }
    const attacks=()=>writes.filter(a=>a.action==='use_skill');
    for(let i=0;i<100 && attacks().length<2;i++)await delay(50);
    assert.deepEqual(views.get(leader).map(v=>v.private.wolf_attack_votes),[[],votes]);
    const followUp=views.get(leader)[1];
    if(writing){
        assert.equal(followUp.noteStatus,'保存中');
        assert.ok(followUp.clock.remainingMs>16000);
        assert.ok(!followUp.options.some(a=>a.tool==='append_note'));
        await host.evaluate(()=>window.releaseHeldNote());
        await waitForDecision(host,{window,seat:leader,tool:'append_note',state:'success'});
    }else{
        assert.ok(followUp.clock.remainingMs>0 && followUp.clock.remainingMs<=7000);
        assert.ok(followUp.options.some(a=>a.tool==='append_note'));
    }
    assert.ok(['wait','recall'].every(tool=>followUp.options.some(a=>a.tool===tool)));
    assert.ok(!writes.some(a=>a.action==='game_chat'));
    assert.deepEqual(attacks().map(a=>a.targets),[[votes[0].target],[votes[0].target]]);
    await host.waitForFunction(id=>{
        const next=document.querySelector('.live-phase')?.dataset.window;
        return next && next!==id;
    },window);
});

test('a rehosted discussion sees a peer reply received during its pending chat',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const proposal='先听队友的刀口。', answer='我建议另一位。', confirm='收到，我同意。';
    let oldSocket,wolf,windowId,rehoused=false;
    const views=[];
    const accepted=await forwardWithReceipts(host,server.url,(_m,route)=>{if(route===oldSocket)return false;},(m,route)=>{
        if(m.data?.text===proposal)oldSocket=route;
    });
    await mockDecisions(context,v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(!attack)return skipNight(v) ?? mockMove(v);
        const chat=text=>({tool:'faction_chat',args:{text}});
        wolf??=v.private.seat;windowId??=v.clock.window;
        if(rehoused){
            views.push(v);
            if(views.length===1)return [chat(confirm),chat('先确认目标。'),chat('这批讨论结束。')];
            return move(attack,{targets:attack.candidates.slice(0,1)});
        }
        const wait={tool:'wait',args:{}};
        if(v.private.seat===wolf)return [chat(proposal),wait,wait,wait];
        if(raw(v).some(e=>e.text===proposal) && v.options.some(a=>a.tool==='faction_chat'))return [chat(answer),wait];
        return wait;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-pending-chat-'+n,{remember:true});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    for(let i=0;i<200 && !accepted.some(a=>a.text===answer);i++)await delay(50);
    assert.ok(accepted.some(a=>a.text===answer));
    const evidence=await host.evaluate(()=>{
        for(const key of Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:requests:'))){
            const s=JSON.parse(sessionStorage[key]);
            if(s.pendingBatch?.remaining?.[0].tool!=='faction_chat')continue;
            const evidence=s.pendingBatch.evidence;
            for(const tool of ['wait','end_speak','pass'])s.toolBatches[tool]=['old-1','old-2'];
            sessionStorage.setItem(key,JSON.stringify(s));
            return {privateSeq:evidence.privateSeq,waitBasis:evidence.waitBasis,requests:s.count};
        }
    });
    assert.ok(evidence?.privateSeq && evidence.waitBasis);
    rehoused=true;await host.reload();await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,wolf).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    const writes=()=>accepted.filter(a=>a.window_id===windowId && a.seat===wolf);
    for(let i=0;i<120 && !writes().some(a=>a.action==='use_skill');i++)await delay(50);
    assert.equal(views.length,2);
    assert.ok(views[0].clock.remainingMs>16000 && views[0].options.some(a=>a.tool==='faction_chat'));
    assert.equal(views[0].batchesRemaining.recall,2);
    assert.partialDeepStrictEqual(views[0].batchesRemaining,{faction_chat:1,use_skill:2});
    assert.partialDeepStrictEqual(views[1].batchesRemaining,{faction_chat:0,use_skill:2});
    for(const view of views){
        assert.ok(['wait','pass'].every(tool=>view.options.some(a=>a.tool===tool)));
        assert.ok(['wait','end_speak','pass'].every(tool=>!(tool in view.batchesRemaining)));
    }
    assert.ok(!views[1].options.some(a=>a.tool==='faction_chat'));
    assert.ok(raw(views[0]).some(e=>e.text===answer));
    assert.deepEqual(views[0].feedback.steps.map(s=>[s.tool,s.state]),[['faction_chat','success'],...Array(3).fill(['wait','success'])]);
    assert.deepEqual(writes().map(a=>a.text ?? a.action),[proposal,confirm,'先确认目标。','这批讨论结束。','use_skill']);
});

for(const urgent of [false,true]) test('rehosting a waiting wolf restores its reserved attack '+
    (urgent?'with a late notebook read':'with its previous notebook'),{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const marker='重连后核对这条刀口笔记', restored=[], waiting=new Set();
    let rehosting=false, windowId, wolf;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(rehosting && m.window_id===windowId && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:urgent?7000:15000}));return false;
        }
    });
    await mockDecisions(context,v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(!attack)return skipNight(v) ?? mockMove(v);
        windowId=v.clock.window;
        if(!rehosting){
            wolf??=v.private.seat;waiting.add(v.private.seat);
            return [{tool:'append_note',args:{text:marker}},{tool:'wait',args:{}}];
        }
        restored.push(v);
        return move(attack,{targets:[attack.candidates.find(n=>n!==wolf && !v.private.mutual_wolves.includes(n))]});
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-rehost-'+n,{remember:true});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    for(let i=0;i<200 && waiting.size<2;i++)await delay(40);
    assert.equal(waiting.size,2);
    for(const seat of waiting)await botRow(host,seat).getByRole('status').filter({hasText:'等待新事件'}).waitFor();
    await button(host,'关闭侧栏').click();
    await host.addInitScript(()=>{
        const get=IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get=function(...args){
            const request=get.apply(this,args);
            if(this.name==='notebooks')request.addEventListener('success',event=>{
                event.stopImmediatePropagation();
                window.releaseNotebook=()=>request.dispatchEvent(new Event('success'));
            },{once:true});
            return request;
        };
    });
    rehosting=true;await host.reload();
    await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,wolf).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    await host.waitForFunction(()=>!!window.releaseNotebook);
    if(!urgent){
        await botRow(host,wolf).getByRole('status').filter({hasText:'等待读取笔记'}).waitFor();
        assert.equal(restored.length,0);
        await host.evaluate(()=>window.releaseNotebook());
    }
    const attacks=()=>accepted.filter(a=>a.window_id===windowId && a.seat===wolf && a.action==='use_skill');
    for(let i=0;i<125 && !attacks().length;i++)await delay(40);
    assert.equal(attacks().length,1);
    assert.deepEqual(restored[0].feedback.steps.map(s=>[s.tool,s.state]),[['append_note','success'],['wait','success']]);
    if(urgent){
        assert.equal(restored.length,1);
        assert.ok(restored[0].clock.remainingMs>0 && restored[0].clock.remainingMs<=7000);
        assert.equal(restored[0].noteStatus,'加载中');
        await host.evaluate(()=>window.releaseNotebook());
    } else {
        assert.equal(restored[0].noteStatus,'就绪');
        assert.deepEqual(restored[0].notes.map(n=>n.text),[marker]);
    }
    // An actual fetch consumes the restored late slot exactly once.
    if(urgent){
        const saved=await host.evaluate(win=>Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:requests:'))
            .map(k=>JSON.parse(sessionStorage.getItem(k))).filter(s=>s.window===win && s.count===2),windowId);
        assert.ok(saved.some(s=>s.continuation===false));
    }
});

for(const localTool of ['recall','append_note']) test('a new speaker acts before an old '+localTool+' finishes and a lost handoff keeps its inferred receipt',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.evaluate(tool=>{
        window.heldReads=[];
        window.recordedBatches=[];
        const method=tool==='recall'?'getAll':'put';
        const store=tool==='recall'?'events':'notebooks';
        const read=IDBObjectStore.prototype[method];
        IDBObjectStore.prototype[method]=function(...args){
            const request=read.apply(this,args);
            if(window.holdRead && this.name===store && (tool==='recall'?args.length===1:args[0].notes.some(n=>n.text==='旧窗口已返回的笔记')))
                request.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    window.heldReads.push(request);
                },{once:true});
            return request;
        };
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
            if(this.name==='decisions' && value.steps)
                window.recordedBatches.push({window:value.window,seat:value.seat,steps:value.steps,outcome:value.outcome});
            return put.call(this,value,...args);
        };
    },localTool);
    const seats=new Map(), writes=[], pending=new Map(), accepted=[], release=Promise.withResolvers();
    let firstWindow, speaker, next, nextView, nextWindow, lost=false;
    t.after(()=>release.resolve());
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(!m.data?.game_id)return;
        const action={seat:seats.get(route),...m.data};
        writes.push(action);pending.set(route,{id:m.request_id,action});
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)seats.set(route,m.current_game.seat);
        const sent=pending.get(route);
        if(m.ok && sent?.id===m.request_id){
            accepted.push(sent.action);
            if(!lost && sent.action.window_id===firstWindow && sent.action.action==='end_speech'){
                lost=true;
                route.send(JSON.stringify({...m,ok:false,error:'timeout'}));return false;
            }
        }
        if(firstWindow && m.event==='room_snapshot' && m.window_id!==firstWindow && m.current_game?.speaker===next)
            nextWindow=m.window_id;
        if(nextWindow && m.window_id===nextWindow && seats.get(route)===next && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:5000}));return false;
        }
    });
    await mockDecisions(context,async v=>{
        const seat=v.private.seat;
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:seat<3}};
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        if(!firstWindow){
            firstWindow=v.clock.window;speaker=v.public.speaker;next=v.public.speech.next;
        }
        if(v.clock.window===firstWindow){
            if(seat===next){
                await host.evaluate(()=>{window.holdRead=true;});
                return localTool==='recall'?[{tool:'recall',args:{query:'警选'}},{tool:'sheriff_candidacy',args:{standing:false}}]:
                    [{tool:'append_note',args:{text:'旧窗口已返回的笔记'}},{tool:'wait',args:{}}];
            }
            if(seat===speaker){
                if(v.batchesRemaining.speak===2)return {tool:'speak',args:{text:'下一位准备发言。'}};
                await release.promise;return {tool:'end_speak',args:{}};
            }
        } else if(seat===next && v.public.speaker===next){
            nextView=v;
            return [{tool:'speak',args:{text:'轮到我了。'}},{tool:'end_speak',args:{}}];
        }
        return mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-read-handoff-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>window.heldReads.length>0);
    release.resolve();
    for(let i=0;i<100 && !accepted.some(a=>a.window_id===nextWindow && a.action==='end_speech');i++)await delay(40);
    assert.ok(nextView && nextView.clock.remainingMs<=5000 && !nextView.recallPage);
    assert.deepEqual(accepted.filter(a=>a.window_id===nextWindow && a.seat===next).map(a=>a.action),['game_chat','end_speech']);
    await host.evaluate(()=>{
        window.holdRead=false;
        for(const request of window.heldReads)request.dispatchEvent(new Event('success'));
    });
    assert.ok(lost);
    await host.waitForFunction(([win,tool])=>[tool,'end_speak'].every(name=>
        window.recordedBatches.some(b=>b.window===win && b.steps.some(s=>s.tool===name && s.state!=='note_pending'))),[firstWindow,localTool]);
    const batches=await host.evaluate(win=>window.recordedBatches.filter(b=>b.window===win),firstWindow);
    const handoff=batches.flatMap(b=>b.steps).find(s=>s.tool==='end_speak');
    assert.equal(handoff.state,'speech_ended');assert.match(handoff.detail,/交棒结果未确认/);
    assert.equal(batches.find(b=>b.steps.some(s=>s.tool==='end_speak')).outcome,handoff.detail);
    const interrupted=batches.findLast(b=>b.seat===next && b.steps.some(s=>s.tool===localTool));
    assert.deepEqual(interrupted.steps.map(s=>s.state),localTool==='recall'?['expired','expired']:['success','expired']);
    if(localTool==='append_note'){
        assert.equal(nextView.noteStatus,'保存中');
        assert.equal(nextView.batchesRemaining.notes,null);
        const books=await host.evaluate(async()=>{
            const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
            try {return await new Promise(ok=>{const r=db.transaction('notebooks').objectStore('notebooks').getAll();r.onsuccess=()=>ok(r.result);});}
            finally {db.close();}
        });
        assert.equal(books.flatMap(book=>book.notes).filter(note=>note.text==='旧窗口已返回的笔记').length,1);
    }
    assert.ok(!writes.some(a=>a.window_id===firstWindow && a.seat===next && a.action==='sheriff_candidacy'));
});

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

test('late voters submit their ballot even when notes are ready or a notebook receipt is delayed',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const marker='投票后记录判断';
    await host.evaluate(marker=>{
        const prepared=new WeakMap(), send=Worker.prototype.postMessage;
        window.ballotPermits=[];
        window.heldBallots={};
        window.ballotDeadlines={};
        Worker.prototype.postMessage=function(message,...args){
            if(message.kind==='decision'){
                const v=JSON.parse(message.observation);
                if(v.clock.phase==='sheriff_vote' && [2,5].includes(v.private.seat))prepared.set(this,v);
            }
            const v=prepared.get(this);
            if(v && message.calibration)window.ballotDeadlines[v.private.seat]=message.deadline;
            if(v && message.dispatch){
                const seat=v.private.seat, {count,purpose}=message.budget;
                window.ballotPermits.push([seat,count,purpose]);
                if(!(seat in window.heldBallots) && (seat===2 || purpose==='reserved') && v.options.some(a=>a.tool==='append_note')){
                    window.heldBallots[seat]=()=>send.call(this,message,...args);
                    return;
                }
            }
            return send.call(this,message,...args);
        };
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
            const request=put.call(this,value,...args);
            if(this.name==='notebooks' && value.notes.length===1 && [marker,'先核对票型'].includes(value.notes[0].text)){
                request.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    const release=()=>request.dispatchEvent(new Event('success'));
                    if(value.notes[0].text===marker)window.releaseNoteReceipt=release;
                    else window.releaseFallbackNote=release;
                },{once:true});
            }
            return request;
        };
    },marker);
    const hands=new Map(), short=new Set();
    let voteWindow;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && m.current_game)hands.set(seat,{route,hand:m});
        if(m.event==='room_snapshot' && m.current_game?.phase==='sheriff_vote')voteWindow=m.window_id;
        if(voteWindow && voteWindow===m.window_id && short.has(seat) && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:seat===5?4400:7200}));return false;
        }
    });
    async function shorten(seat){
        short.add(seat);
        const {route,hand}=hands.get(seat);
        route.send(JSON.stringify({...hand,event:'calibration',remaining_ms:seat===5?4400:7200}));
        await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    }
    const views=new Map();
    await mockDecisions(context,async v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<2}};
        const seat=v.private.seat, vote=v.options.find(a=>a.tool==='vote');
        if(v.clock.phase!=='sheriff_vote' || !vote)return skipNight(v) ?? mockMove(v);
        const prompts=views.get(seat) ?? [];prompts.push(v);views.set(seat,prompts);
        const ballot=move(vote,{target:vote.candidates[0]});
        if(seat===2)return [{tool:'append_note',args:{text:'🐺'.repeat(201)}},ballot,{tool:'append_note',args:{text:'参数错误后仍保存'}}];
        if(seat===3)return [ballot,{tool:'append_note',args:{text:marker}},{tool:'append_note',args:{text:'待核对时的第二条笔记'}}];
        if(seat===5 && prompts.length===1)return {tool:'append_note',args:{text:'保留下一次投票'}};
        if(seat===5)return [{tool:'update_note',args:{note_id:v.notes[0].id,text:'投票已完成'}},ballot];
        if(seat===4 && prompts.length===1){
            await shorten(seat);
            return {tool:'append_note',args:{text:'先核对票型'}};
        }
        return ballot;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-ballot-note-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>!!window.releaseNoteReceipt && !!window.releaseFallbackNote && Object.keys(window.heldBallots).length===2);
    await Promise.all([shorten(2),shorten(3),shorten(5)]);
    // Crossing eight seconds must keep the original Worker and its full menu, including recall.
    await host.waitForFunction(()=>{
        const now=performance.timeOrigin+performance.now();
        return window.ballotDeadlines[2]-now<=7200 && window.ballotDeadlines[5]-now<=4400;
    },undefined,{timeout:3000});
    const remaining=await host.evaluate(()=>{
        const now=performance.timeOrigin+performance.now();
        const times=[2,5].map(seat=>window.ballotDeadlines[seat]-now);
        Object.values(window.heldBallots).forEach(release=>release());
        return times;
    });
    assert.ok(remaining[0]>0 && remaining[0]<=7200 && remaining[1]>0 && remaining[1]<=4400,JSON.stringify(remaining));
    const voted=seat=>accepted.filter(a=>a.window_id===voteWindow && a.seat===seat && a.action==='vote');
    for(let i=0;i<120 && ![2,3,4,5].every(seat=>voted(seat).length);i++)await delay(40);
    for(const seat of [2,3,4,5])assert.equal(voted(seat).length,1);
    const permits=await host.evaluate(()=>window.ballotPermits);
    assert.deepEqual(permits.filter(([n])=>n===2),[[2,0,'first']]);
    assert.deepEqual(permits.filter(([n])=>n===5),[[5,0,'first'],[5,1,'reserved']]);
    assert.equal(views.get(2).length,1);
    assert.equal(views.get(4).length,1);
    assert.equal(voted(4)[0].target,null);
    assert.equal(views.get(5).length,2);
    for(const v of [views.get(2)[0],views.get(5)[1]]){
        assert.equal(v.noteStatus,'就绪');
        assert.ok(v.clock.remainingMs>8000);
        assert.deepEqual(v.options.map(a=>a.tool),v.private.seat===5?['vote','append_note','update_note','delete_note','recall']:['vote','append_note','recall']);
    }
    const failed=await waitForDecision(host,{window:voteWindow,seat:2,tool:'append_note',state:'failed'});
    assert.equal(failed.outcome,'已受理');
    assert.deepEqual(failed.steps.map(s=>s.state),['failed','success','success']);
    assert.equal(failed.steps[1].value.id,1);
    assert.equal(failed.failures,0);
    const updated=await waitForDecision(host,{window:voteWindow,seat:5,tool:'update_note',state:'success'});
    assert.deepEqual(updated.steps.map(s=>s.tool),['update_note','vote']);
    assert.equal(updated.outcome,'已受理');
    await waitForDecision(host,{window:voteWindow,seat:4,kind:'automatic',tool:'vote',state:'success'});
    await host.evaluate(()=>{window.releaseNoteReceipt();window.releaseFallbackNote();});
    await waitForDecision(host,{window:voteWindow,seat:4,tool:'append_note',state:'success'});
    const state=await host.waitForFunction(async marker=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        try {
            const rows=async name=>new Promise(ok=>{const r=db.transaction(name).objectStore(name).getAll();r.onsuccess=()=>ok(r.result);});
            const batch=(await rows('decisions')).find(e=>e.steps?.some(s=>s.args.text===marker));
            if(batch?.steps[0].state==='success')return {steps:batch.steps.map(s=>[s.tool,s.state]),
                noteId:batch.steps[0].value.id,notes:(await rows('notebooks')).flatMap(b=>b.notes)};
        } finally {db.close();}
    },marker);
    const saved=await state.jsonValue();
    assert.deepEqual(saved.steps,[['append_note','success'],['append_note','success'],['vote','success']]);
    assert.equal(saved.notes.find(n=>n.text===marker).id,saved.noteId);
    assert.deepEqual(saved.notes.map(n=>n.text).sort(),[marker,'待核对时的第二条笔记','先核对票型','投票已完成','参数错误后仍保存'].sort());
    await state.dispose();
});

test('a voter retries with delivered history before a slow archive read can consume the dispatch budget',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.evaluate(()=>{
        const getAll=IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll=function(...args){
            if(this.name==='events' && args.length===1 && window.archiveFault==='fail'){
                window.archiveFault=null;
                throw new DOMException('Read failed');
            }
            const request=getAll.apply(this,args);
            if(this.name==='events' && args.length===1 && window.archiveFault==='hold'){
                window.archiveFault=null;
                request.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    window.releaseHistory=()=>request.dispatchEvent(new Event('success'));
                },{once:true});
            }
            return request;
        };
    });
    let socket, hand, windowId, end;
    const views=[];
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===3){socket=route;hand=m;}
        if(end && route===socket && m.window_id===windowId && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:Math.max(0,end-Date.now())}));return false;
        }
    });
    await mockDecisions(context,async(v,route)=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<2}};
        if(v.private.seat!==3 || v.clock.phase!=='sheriff_vote')return skipNight(v) ?? mockMove(v);
        views.push(v);windowId=v.clock.window;
        if(views.length===1){
            await host.evaluate(()=>{window.archiveFault='fail';});
            return {tool:'recall',args:{query:'警选'}};
        }
        if(views.length===2){
            await host.evaluate(()=>{window.archiveFault='hold';});
            await route.fulfill({status:503,json:{error:{message:'retry this ballot'}}});return;
        }
        return {tool:'vote',args:{target:0}};
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-history-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>!!window.releaseHistory);
    end=Date.now()+12000;
    socket.send(JSON.stringify({...hand,event:'calibration',remaining_ms:12000}));
    const votes=()=>accepted.filter(a=>a.seat===3 && a.window_id===windowId && a.action==='vote');
    for(let i=0;i<100 && !votes().length;i++)await delay(40);
    assert.deepEqual(votes().map(a=>a.target),[0]);
    assert.equal(views.length,3);
    assert.ok(views[2].clock.remainingMs>8000 && views[2].clock.remainingMs<=12000);
    assert.ok(views[2].historyGap && raw(views[2]).length);
    await host.evaluate(()=>window.releaseHistory());
});

for(const [mode,tool] of [['through an interrupted archive write','append_note'],['while verifying the note on a short clock','append_note'],
    ['after editing','update_note'],['after deleting','delete_note']])
test('rehosting after the notebook transaction commits resumes the original signup exactly once '+mode,{timeout:60000},async t=>{
    const short=mode.startsWith('while');
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let windowId,calls=0;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(m.event==='room_snapshot' && m.current_game?.phase==='sheriff_signup')windowId=m.window_id;
        if(short && windowId && m.window_id===windowId && ['calibration','room_snapshot'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:7000}));return false;
        }
    });
    const text='报名前记下的判断';
    await host.evaluate(({text,tool})=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(book,...args){
            const req=put.call(this,book,...args);
            if(this.name==='notebooks' && (tool==='delete_note' ? !book.notes.length : book.notes.some(n=>n.text===text))){
                req.addEventListener('success',e=>e.stopImmediatePropagation(),{once:true});
                this.transaction.addEventListener('complete',()=>window.committedNote=book);
            }
            return req;
        };
    },{text,tool});
    await mockDecisions(context,v=>{
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==0)return;
        calls++;windowId=v.clock.window;
        if(!short && calls===1)return [{tool:'recall',args:{query:'本局没有这段话'}},{tool:'append_note',args:{text:'第一批判断'}}];
        if(!short)return [{tool:'recall',args:{query:'public#1'}},
            {tool,args:tool==='append_note'?{text}:tool==='delete_note'?{note_id:1}:{note_id:1,text}},
            {tool:'recall',args:{query:'窗口'+windowId}},{tool:'append_note',args:{text:'第二批续写'}},
            {tool:'sheriff_candidacy',args:{standing:true}}];
        return [{tool:'sheriff_candidacy',args:{standing:true}},{tool:'append_note',args:{text}},
            {tool:'append_note',args:{text:'超'.repeat(201)}}];
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-committed-note-'+n,{remember:n===0});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const book=await (await host.waitForFunction(()=>window.committedNote)).jsonValue();
    const receipts=book.receipts[windowId];
    assert.equal(new Set(receipts.map(step=>step.batchId)).size,short?1:2);
    const savedKey=await host.waitForFunction(({batchId,short})=>Object.entries(sessionStorage)
        .filter(([key])=>key.startsWith('lycan:host:requests:'))
        .map(([,value])=>JSON.parse(value))
        .flatMap(saved=>short?saved.pendingNotes:[saved.pendingBatch])
        .find(batch=>batch?.decisionKey?.[1]===batchId)?.decisionKey,{batchId:receipts.at(-1).batchId,short});
    const decisionKey=await savedKey.jsonValue();
    await savedKey.dispose();
    assert.ok(decisionKey);
    await host.reload();await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    const interrupt=mode.startsWith('through');
    await host.evaluate(({short,interrupt})=>{
        const proto=IDBObjectStore.prototype,get=proto.get,put=proto.put;
        window.heldNoteReads=[];
        proto.get=function(...args){
            const req=get.apply(this,args);
            if(short && this.name==='notebooks')req.addEventListener('success',e=>{
                e.stopImmediatePropagation();window.heldNoteReads.push(req);
            },{once:true});
            return req;
        };
        proto.put=function(value,...args){
            const req=put.call(this,value,...args);
            if(interrupt && this.name==='decisions' && value.kind==='restored' && value.steps?.some(s=>s.tool==='append_note')){
                this.transaction.abort();
                window.archiveInterrupted=true;
            }
            return req;
        };
    },{short,interrupt});
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,0).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    const match={window:windowId,seat:0,kind:short?undefined:'restored',tool};
    if(short){
        await host.waitForFunction(()=>window.heldNoteReads.length>=2);
        assert.equal(accepted.filter(a=>a.seat===0 && a.action==='sheriff_candidacy').length,1);
        await host.evaluate(()=>window.heldNoteReads.forEach(req=>req.dispatchEvent(new Event('success'))));
    }else if(interrupt){
        await host.waitForFunction(()=>window.archiveInterrupted);
        await button(host,'关闭侧栏').click();
        await host.reload();await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
        await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
        await botRow(host,0).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    }
    const recorded=await waitForDecision(host,{...match,state:'success'});
    const {steps,failures}=recorded;
    assert.deepEqual(recorded.decisionKey.slice(-2),decisionKey);
    assert.equal(recorded.copies,1);
    assert.deepEqual(steps.map(s=>s.tool),short?['append_note','append_note','sheriff_candidacy']:
        ['recall',tool,'recall','append_note','sheriff_candidacy']);
    assert.deepEqual(steps.map(s=>s.state),short?['success','failed','success']:Array(5).fill('success'));
    if(short){
        assert.equal(failures,0);
        const budget=await host.evaluate(win=>Object.entries(sessionStorage).filter(([k])=>k.startsWith('lycan:host:requests:'))
            .map(([,v])=>JSON.parse(v)).find(v=>v.window===win && v.signupConfirmed),windowId);
        assert.equal(budget.failures,0);
        assert.deepEqual(budget.pendingNotes,[]);
    }
    const committed=steps.find(s=>s.tool===tool);
    assert.deepEqual(receipts.at(-1),{batchId:committed.batchId,index:committed.index,noteId:committed.value.id});
    if(!short)assert.equal(steps[3].value.id,tool==='delete_note'?2:3,'the second batch can resume and append one new note after rehosting');
    assert.equal(accepted.filter(a=>a.seat===0 && a.action==='sheriff_candidacy').length,1);
    assert.equal(calls,short?1:2);
});

test('a rehosted voter continues the same recall page and casts its ballot',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{sheriff:true});
    const accepted=await forwardWithReceipts(host,server.url,()=>{});
    const query='核对翻页', firstPage=Promise.withResolvers(), restored=[], views=[];
    let rehosting=false;
    await mockDecisions(context,v=>{
        if(v.clock.phase==='night_actions')return; // Advance each night window from the fixture.
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<=2}};
        if(v.clock.phase==='sheriff_speech')return {tool:v.public.speaker===v.private.seat?'end_speak':'wait',args:{}};
        if(v.private.seat!==3 || v.clock.phase!=='sheriff_vote')return mockMove(v);
        if(!rehosting){
            views.push(v);
            if(!v.recallPage)return [
                ...['不存在的记录', '警选', query].map(query=>({tool:'recall',args:{query}})),
                ...['第一页','投票依据','待确认'].map(text=>({tool:'append_note',args:{text}})),
            ];
            // An intervening batch replaces the recall receipt before the page reloads.
            if(v.feedback.steps[0].tool==='recall')return [
                {tool:'update_note',args:{note_id:v.notes[0].id,text:'已核对第一页'}},
                {tool:'delete_note',args:{note_id:v.notes[0].id}},
                {tool:'append_note',args:{text:'继续查更早记录'}},
                {tool:'update_note',args:{note_id:v.notes[1].id,text:'保留投票依据'}},
                {tool:'delete_note',args:{note_id:v.notes[2].id}},
            ];
            firstPage.resolve(v);return;
        }
        restored.push(v);
        return restored.length===1 ? {tool:'recall',args:{query:'更早'}} : {tool:'vote',args:{target:0}};
    });
    for(let n=1;n<6;n++)await addSeat(host,n,'deepseek','offline-pages-'+n,{remember:n===3});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const phase=host.locator('.live-phase');
    await phase.waitFor();
    while(await phase.getAttribute('data-phase')==='night_actions'){
        const id=await phase.getAttribute('data-window');
        await server.advance();
        await host.waitForFunction(win=>document.querySelector('.live-phase')?.dataset.window!==win,id);
    }
    await host.locator('.turn-card[data-action="sheriff_candidacy"] [data-accept]').click();
    await host.locator('.turn-card[data-action="end_speech"] [data-accept]').click();
    await openChat(host);
    for(let n=0;n<30;n++){
        const line=query+' '+n;
        await host.getByLabel('发言内容').fill(line);
        await button(host,'发送发言').click();
        await host.locator('.chat-history').getByText(line,{exact:true}).waitFor();
    }
    await button(host,'收起聊天').click();
    await button(host,'结束发言').click();
    const first=await firstPage.promise;
    assert.partialDeepStrictEqual(views.map(v=>v.batchesRemaining),[{recall:2,notes:2},{recall:1,notes:1},{recall:1,notes:0}]);
    assert.ok(views[1].feedback.steps.length===6 && views[1].feedback.steps.every(s=>s.state==='success'));
    assert.deepEqual(views[1].feedback.steps[0].value.entries,[],'an empty lookup still executed');
    assert.equal('recalled' in views[1],false);
    assert.deepEqual(lastRecall(views[1]).entries,first.recalled,'a later note batch must not lose the current page');
    assert.deepEqual(first.notes,[{id:4,text:'已核对第一页'},{id:6,text:'保留投票依据'},{id:5,text:'继续查更早记录'}]);
    assert.deepEqual(first.feedback.steps.map(s=>s.state),['success','expired','success','success','success']);
    assert.deepEqual(first.feedback.steps.map(s=>s.value?.id),[4,undefined,5,6,3]);
    assert.ok(first.options.some(a=>a.tool==='recall') && !first.options.some(a=>a.tool.endsWith('_note')));
    assert.ok(first.recallPage.hasEarlier);
    assert.equal(first.recalled.length,24);
    rehosting=true;await host.reload();
    await host.locator('.live-phase[data-window="'+first.clock.window+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,3).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    const votes=()=>accepted.filter(a=>a.seat===3 && a.window_id===first.clock.window && a.action==='vote');
    for(let i=0;i<160 && !votes().length;i++)await delay(40);
    assert.deepEqual(votes().map(a=>a.target),[0]);
    assert.equal(restored.length,2);
    assert.deepEqual(restored[0].notes,first.notes);
    assert.deepEqual(restored[0].recallPage,first.recallPage);
    assert.deepEqual(restored[0].recalled,first.recalled);
    assert.deepEqual(restored[0].feedback.steps.map(s=>s.tool),['update_note','delete_note','append_note','update_note','delete_note']);
    assert.partialDeepStrictEqual(restored.map(v=>v.batchesRemaining),[{recall:1,notes:0,vote:2},{recall:0,notes:0,vote:2}]);
    assert.ok(!restored[1].options.some(a=>a.tool==='recall' || a.tool.endsWith('_note')));
    assert.equal(restored[1].feedback.steps[0].state,'success');
    assert.equal(restored[1].recallPage.hasEarlier,false);
    assert.equal('recalled' in restored[1],false);
    assert.deepEqual(lastRecall(restored[1]).entries.map(r=>r.event.text),Array.from({length:6},(_,i)=>query+' '+i));
});

test('a speaker recalls live evidence and hands over while the previous window is still being archived',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.evaluate(()=>{
        window.heldDeclarations=new Map();
        const put=IDBObjectStore.prototype.put, read=IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.put=function(value,...args){
            const request=put.call(this,value,...args);
            if(this.name==='decisions' && value.input && value.steps?.some(s=>s.tool==='sheriff_candidacy' && s.detail==='已受理')){
                const v=JSON.parse(value.input);
                if(v.clock.phase==='sheriff_signup')request.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    window.heldDeclarations.set(v.private.seat,{at:performance.now(),request});
                },{once:true});
            }
            return request;
        };
        IDBObjectStore.prototype.getAll=function(...args){
            if(window.failRecall && this.name==='events' && args.length===1)throw new DOMException('Archive unavailable');
            return read.apply(this,args);
        };
    });
    let speaker, window, event, followup;
    await mockDecisions(context,async v=>{
        if(v.clock.phase!=='sheriff_speech' || v.private.seat!==v.public.speaker)return skipNight(v) ?? mockMove(v);
        if(!window){
            speaker=v.private.seat;window=v.clock.window;
            event=v.history.find(h=>h.source==='public').recent.at(-1);
            await host.evaluate(()=>{globalThis.failRecall=true;});
            assert.ok(!v.options.some(a=>a.tool==='wait'));
            return [{tool:'recall',args:{query:'public#'+event.seq}},{tool:'speak',args:{text:'我已核对公开记录。'}}];
        }
        if(v.clock.window===window){
            followup=v;
            return {tool:'end_speak',args:{}};
        }
        return mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-storage-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const writes=()=>trace.accepted.filter(a=>a.seat===speaker && a.window_id===window);
    for(let i=0;i<300 && !writes().some(a=>a.action==='end_speech');i++)await delay(50);
    assert.deepEqual(writes().map(a=>a.action),['game_chat','end_speech']);
    assert.ok(followup.historyGap);
    assert.equal(lastRecall(followup).entries[0].event.seq,event.seq);
    assert.deepEqual(followup.feedback.steps.map(s=>[s.tool,s.state]),[['recall','success'],['speak','success']]);
    assert.equal(followup.feedback.steps[0].value.gap,true);
    const heldMs=await host.evaluate(seat=>{
        const held=globalThis.heldDeclarations;
        const elapsed=performance.now()-held.get(seat).at;
        for(const {request} of held.values())request.dispatchEvent(new Event('success'));
        return elapsed;
    },speaker);
    assert.ok(heldMs<8000,'the handoff completed before the archive timeout');
});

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
    await server.advance();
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
    await server.advance();await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor();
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
    // The bots finish the night. Advancing a stale night snapshot can close signup on the server.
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
        const timing=await host.waitForFunction(async()=>{
            const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
            try {
                const rows=await new Promise(ok=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);});
                const e=rows.find(e=>e.result?.detail==='模型模块加载失败');
                return e && {queuedMs:e.queuedMs,elapsedMs:e.elapsedMs};
            } finally { db.close(); }
        });
        const {queuedMs,elapsedMs}=await timing.jsonValue();await timing.dispose();
        assert.ok(Number.isFinite(queuedMs) && queuedMs===elapsedMs,'pre-dispatch failures accrue only queue time');
    }
    for(let i=0;i<100 && !accepted(5);i++)await delay(40);
    assert.deepEqual(trace.accepted.filter(a=>a.seat===5 && a.window_id===window && a.action==='sheriff_candidacy').map(a=>a.standing),[false]);
    first.resolve();
    for(let i=0;i<80 && !accepted(0);i++)await delay(40);
    assert.ok(accepted(0),'delayed first request can submit after a later one');
    await server.advance();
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

test('an in-flight AI rechecks new evidence and promptly releases a withdrawn invitation in the same window',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const sockets=new Map(), writes=[], withdrawnWrites=[], views=[];
    const resume=Promise.withResolvers(), withdrawn=Promise.withResolvers(), ballot=Promise.withResolvers(), chat=Promise.withResolvers();
    let finalDecisions=0;
    const invitation={action:'decision',decision_id:'55',choices:['accept','reject'],candidates:[],min_targets:0,max_targets:0};
    t.after(()=>{resume.resolve();withdrawn.resolve();chat.resolve();});
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(m.data?.action==='sheriff_candidacy' && sockets.get(route)?.hand?.current_game?.seat===0)writes.push(m.data.standing);
        if(m.data?.action==='decision' && m.data.decision_id===invitation.decision_id)withdrawnWrites.push(m.data);
    },(m,route)=>{
        const data=sockets.get(route) ?? {};
        if(m.event==='room_snapshot')data.room=m;
        if(m.event==='private_snapshot')data.hand=m;
        sockets.set(route,data);
    });
    await mockDecisions(context,async v=>{
        const option=v.options.find(a=>a.action==='sheriff_candidacy');
        if(v.clock.phase!=='sheriff_signup' || !option)return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==0)return;
        views.push(v);
        if(views.length===1){await resume.promise;return move(option,{standing:false});}
        const pending=v.options.find(a=>a.decision_id===invitation.decision_id);
        if(pending){await withdrawn.promise;return move(pending,{choice:'accept'});}
        const recall=v.options.find(a=>a.action==='recall');
        if(recall && !v.recallPage)return move(recall,{query:'3号'});
        if(recall && v.recallPage.query==='3号')return [move(recall,{query:'更早'}),move(recall,{query:'窗口'+v.clock.window})];
        finalDecisions++; ballot.resolve(); await chat.promise;
        return move(option,{standing:true});
    });
    for(let n=0;n<6;n++){
        await addSeat(host,n,'deepseek','offline-evidence-'+n);
    }
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await host.locator('.live-phase').waitFor();
    await host.locator('.live-phase[data-phase="sheriff_signup"]').waitFor({timeout:45000});
    for(let n=0;n<100 && !views.length;n++)await delay(40);
    assert.equal(views.length,1);
    const [socket,{room,hand}]=[...sockets].find(([,s])=>s.hand?.current_game?.seat===0);
    const version=String(BigInt(room.version)+1n);
    // Deliver a fixed public-state replay over this seat's normal browser transport.
    const changedRoom={...room,version,current_game:{...room.current_game,sheriff:null,badge_discarded:true,bear_roared:true}};
    const group={action:'game_chat',channel:'collaboration',decision_id:'56'};
    const changedHand={...hand,version,chat:{...hand.chat,collaboration:'write'},actions:[...hand.actions,group]};
    socket.send(JSON.stringify(changedRoom));
    socket.send(JSON.stringify({...changedHand,actions:[...changedHand.actions,invitation]}));
    const privateSeq=String(BigInt(hand.private_seq)+1n);
    const recovered={room_id:room.room_id,game_id:room.game_id,window_id:room.window_id,version,public_seq:room.public_seq,
        stream:'private',private_stream_id:hand.private_stream_id,water:privateSeq,truncated:false,
        events:[{event:'chat',seq:privateSeq,window_id:room.window_id,sender:'77',channel:'collaboration',decision_id:group.decision_id,text:'补发的协作提议'}]};
    for(const event of ['sync_batch','event_batch'])socket.send(JSON.stringify({...recovered,event}));
    const events=[{event:'window_opened',window_id:room.window_id,phase:'sheriff_signup'},
        ...Array.from({length:28},(_,i)=>({event:'chat',channel:'game',seat:3,window_id:room.window_id,text:'公开发言 '+i})),
        {event:'host_changed',user_id:room.current_game.participants.find(p=>p.seat===3).user_id},
        {event:'death',seat:3},{event:'card_revealed',seat:3,role:'seer'},
        {event:'public_skill_used',window_id:room.window_id,skill:'shoot',actor:4,targets:[3]}]
        .map((event,i)=>({...event,seq:String(BigInt(room.public_seq)+BigInt(i+1))}));
    const seq=events.at(-1).seq;
    socket.send(JSON.stringify({event:'event_batch',room_id:room.room_id,game_id:room.game_id,window_id:room.window_id,version,
        remaining_ms:room.remaining_ms,public_seq:seq,stream:'public',water:seq,truncated:false,events}));
    await host.waitForFunction(async seq=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        const rows=await new Promise(ok=>{const r=db.transaction('events').objectStore('events').getAll();r.onsuccess=()=>ok(r.result);});
        db.close();return rows.some(e=>e.seq===seq && e.event==='public_skill_used' && e.skill==='shoot');
    },seq);
    resume.resolve();
    for(let n=0;n<120 && !views.some(v=>v.options.some(a=>a.decision_id===invitation.decision_id));n++)await delay(40);
    assert.ok(views.some(v=>v.options.some(a=>a.decision_id===invitation.decision_id)));
    const revoked=String(BigInt(version)+1n);
    socket.send(JSON.stringify({...changedRoom,version:revoked,public_seq:seq}));
    socket.send(JSON.stringify({...changedHand,version:revoked,public_seq:seq,private_seq:privateSeq}));
    await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    withdrawn.resolve();
    await ballot.promise;
    const extra=String(BigInt(seq)+1n);
    socket.send(JSON.stringify({event:'event_batch',room_id:room.room_id,game_id:room.game_id,window_id:room.window_id,version:revoked,
        public_seq:extra,remaining_ms:room.remaining_ms,stream:'public',water:extra,truncated:false,
        events:[{seq:extra,event:'chat',channel:'game',seat:3,window_id:room.window_id,text:'补充发言，权限不变'}]}));
    await host.waitForFunction(async seq=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        try {
            const events=await new Promise(ok=>{const r=db.transaction('events').objectStore('events').getAll();r.onsuccess=()=>ok(r.result);});
            return events.some(e=>e.seq===seq && e.text==='补充发言，权限不变');
        } finally { db.close(); }
    },extra);
    chat.resolve();
    for(let n=0;n<160 && !writes.length;n++)await delay(40);
    assert.equal(finalDecisions,1,'chat alone must not discard the in-flight decision');
    assert.deepEqual(writes,[true]);
    const firstLookup=views.find(v=>v.recallPage?.query==='3号');
    assert.ok(firstLookup?.recallPage.hasEarlier && lastRecall(firstLookup).entries.length===24);
    const lastLookup=views.find(v=>v.batchesRemaining.recall===0);
    assert.ok(lastLookup && !lastLookup.options.some(a=>a.tool==='recall') && lastLookup.options.some(a=>a.tool==='append_note'));
    const earlier=lastLookup.feedback.steps[0].value.entries;
    assert.ok(earlier.some(r=>r.event.text==='公开发言 0'));
    const firstSeatPage=lastRecall(firstLookup).entries;
    assert.ok([...firstSeatPage,...earlier].some(r=>
        r.event.event==='host_changed' && lastLookup.roster.some(p=>p.user_id===r.event.user_id && p.seat===r.event.seat)));
    assert.ok(views.some(v=>v.recallPage?.query==='窗口'+room.window_id &&
        ['death','card_revealed'].every(type=>lastRecall(v).entries.some(r=>r.event.event===type && r.event.observed_window===room.window_id))));
    assert.ok(views.every(v=>v.roster.every(p=>typeof p.user_id==='string')));
    await delay(200);
    assert.deepEqual(withdrawnWrites,[]);
    const replayed=views.filter(v=>raw(v).some(e=>e.text==='补发的协作提议'));
    assert.ok(replayed.length);
    assert.ok(replayed.every(v=>!v.options.some(a=>a.decision_id===group.decision_id)),'a repeated sync message cannot invite another reply');
    assert.ok(views.slice(1).some(v=>v.clock.window===views[0].clock.window && v.public.badgeDiscarded && v.public.bearRoared &&
        raw(v).some(e=>e.seq===seq && e.skill==='shoot')));
});

test('a blocked recording upgrade, a late speech echo, a spectator join and a shortened clock still allow real speech and ballot writes',{timeout:100000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const blocker=await context.newPage(); await blocker.goto(origin);
    await blocker.evaluate(()=>new Promise((resolve,reject)=>{
        const request=indexedDB.open('lycan-game-recordings',1);
        request.onsuccess=()=>{window.heldRecording=request.result; resolve();};
        request.onerror=()=>reject(request.error);
    }));
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const line='我已经发言，请核对回显。';
    const hands=new Map(), requests=new Map(), accepted=[], held=[];
    const voteGate=Promise.withResolvers(), spectatorSeen=Promise.withResolvers();
    t.after(()=>voteGate.resolve());
    let speaker, speechWindow, speakerRoute, voter, calibratedRoute, calibratedWindow, voteDeadline;
    let voteCalls=0, released=false, speechCalls=0, endCalls=0, speechWrites=0, rejectedEnds=0, releaseEnd=false;
    let invalidSpeechWindow, invalidDrafts=0;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(m.data?.text===line){speakerRoute=route;speechWrites++;}
        if(route===speakerRoute && m.data?.action==='end_speech' && !releaseEnd) {
            const error='invalid_command'; if (++rejectedEnds===3) releaseEnd=true;
            route.send(JSON.stringify({ok:false,op:m.op,request_id:m.request_id,error}));
            return false;
        }
        if(route===speakerRoute && !released && m.op==='room_snapshot'){
            route.send(JSON.stringify({ok:false,op:m.op,request_id:m.request_id,error:'invalid_reply'}));
            return false;
        }
        if(!requests.has(route))requests.set(route,new Map());
        if(m.data?.action)requests.get(route).set(m.request_id,m.data);
    },(m,route)=>{
        if(m.event==='private_snapshot')hands.set(route,m);
        const seat=hands.get(route)?.current_game?.seat;
        if(route===calibratedRoute && m.window_id===calibratedWindow && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:Math.max(0,voteDeadline-Date.now())}));return false;
        }
        if(m.event==='event_batch' && route===speakerRoute && !released && m.events.some(e=>e.text===line)){
            held.push(m);return false;
        }
        if(voter!==undefined && seat===voter && m.events?.some(e=>e.event==='member_joined'))spectatorSeen.resolve();
        const write=requests.get(route)?.get(m.request_id);
        if(m.ok && write){
            accepted.push({...write,seat});
            if(write.text===line && !released){
                route.send(JSON.stringify({...m,ok:false,error:'timeout'}));return false;
            }
        }
    });
    await mockDecisions(context,async(v,route)=>{
        const opt=name=>v.options.find(a=>a.action===name);
        if(v.clock.phase==='sheriff_signup')return move(opt('sheriff_candidacy'),{standing:v.private.seat<3});
        if(v.clock.phase==='sheriff_speech' && v.private.seat===v.public.speaker){
            speechWindow??=v.clock.window;
            if(speechWindow===v.clock.window){
                speaker=v.private.seat;
                assert.equal(v.historyGap,true);
                const chat=v.options.find(a=>a.tool==='speak');
                if(v.feedback?.steps?.some(s=>s.tool==='end_speak' && s.state==='failed')){
                    endCalls++;
                    assert.equal(v.batchesRemaining.speak,1);
                    return move(opt('end_speech'));
                }
                if(chat && ++speechCalls===1){
                    await route.fulfill({status:503,json:{error:{message:'offline temporary failure'}}});return;
                }
                return chat ? [move(opt('end_speech')),move(chat,{text:line})] : move(opt('end_speech'));
            }
            invalidSpeechWindow??=v.clock.window;
            if(v.clock.window===invalidSpeechWindow){
                if(invalidDrafts<2){
                    invalidDrafts++; const tool='speak';
                    return move(v.options.find(a=>a.tool===tool),{text:'   '});
                }
                assert.ok(v.options.some(a=>a.tool==='speak'));
                return move(opt('end_speech'));
            }
        }
        if(v.clock.phase==='sheriff_vote' && opt('vote')){
            assert.ok(!opt('wait'),'a ballot must be cast explicitly');
            voter??=v.private.seat;
            if(v.private.seat===voter){
                voteCalls++;
                if(voteCalls===1)assert.ok(opt('recall'),'the in-flight ballot was offered a history lookup');
                await voteGate.promise;
                return [move(opt('recall'),{query:'3号'}),move(opt('vote'),{target:opt('vote').candidates[0]})];
            }
            return move(opt('vote'),{target:opt('vote').candidates[0]});
        }
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-receipt-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor({timeout:40000});
    for(let n=0;n<120 && !held.length;n++)await delay(50);
    assert.equal(held.length,1);
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    const row=await openSeat(host,speaker);
    await row.locator('[data-submit-state="unknown"]').waitFor();
    assert.equal(endCalls,0);
    released=true;speakerRoute.send(JSON.stringify(held[0]));
    for(let n=0;n<150 && !accepted.some(a=>a.action==='end_speech' && a.window_id===speechWindow);n++)await delay(50);
    assert.deepEqual([speechCalls,endCalls,speechWrites,accepted.filter(a=>a.text===line).length],[2,1,1,1]);
    assert.equal(rejectedEnds,3,'the first automatic handoff was rejected and retried without a model request');
    assert.ok(accepted.some(a=>a.action==='end_speech' && a.window_id===speechWindow && a.seat===speaker));
    for(let n=0;n<180 && voter===undefined;n++)await delay(50);
    assert.ok(voter!==undefined);
    assert.equal(invalidDrafts,2);
    assert.ok(accepted.some(a=>a.window_id===invalidSpeechWindow && a.action==='end_speech'));
    assert.ok(!accepted.some(a=>a.window_id===invalidSpeechWindow && a.action==='game_chat'));
    const observer=await player(context,origin,server.url,'新旁观');
    await enter(observer,await host.locator('.live-table').getAttribute('data-room'));
    await spectatorSeen.promise;
    const [socket,hand]=[...hands].find(([,h])=>h.current_game?.seat===voter);
    calibratedRoute=socket; calibratedWindow=hand.window_id; voteDeadline=Date.now()+4000;
    socket.send(JSON.stringify({...hand,event:'calibration',remaining_ms:4000}));
    await delay(200);
    voteGate.resolve();
    for(let n=0;n<100 && !accepted.some(a=>a.action==='vote' && a.seat===voter);n++)await delay(50);
    assert.equal(voteCalls,1);
    assert.equal(accepted.filter(a=>a.action==='vote' && a.seat===voter).length,1);
});

async function configureTwoWitches(host){
    await button(host,'关闭侧栏').click();await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    for(const [name,count] of Object.entries({狼人:3,平民:1,觉醒女巫:2,预言家:0,猎人:0,愚者:0,女巫:0}))
        await host.getByRole('spinbutton',{name,exact:true}).fill(String(count));
    await button(host,'应用配牌与房规').click();await host.locator('[data-preset="custom"]').waitFor();
    await button(host,'关闭配置').click();await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
}

for(const [lost,error] of [['game_chat','forbidden'],['decision','wrong_phase']])
test('a rejected replay of a withdrawn '+lost+' releases the next same-window action',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const collaboration=lost==='decision';
    if(collaboration)await configureTwoWitches(host);
    const replay=Promise.withResolvers(), withdrawn=Promise.withResolvers();
    const roles=new Map(), writes=[], prompts=[];
    let actor,target,windowId,rejection;
    t.after(()=>withdrawn.resolve());
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && m.current_game)roles.set(seat,m.current_game.role);
        if(seat!==actor || writes.length<2)return;
        if(m.request_id===writes[1].request_id)rejection=m.error;
        if(m.event==='private_snapshot' && m.window_id===windowId && !m.actions.some(a=>collaboration ?
            a.decision_id===writes[0].data.decision_id : a.channel==='faction'))withdrawn.resolve();
    },async m=>{
        if(m.data?.action!==lost || m.data.window_id!==windowId)return;
        writes.push(m);
        if(writes.length===1)return false;
        if(writes.length===2){replay.resolve();await withdrawn.promise;}
    });
    const seats=role=>[...roles.keys()].filter(seat=>roles.get(seat)===role).sort((a,b)=>a-b);
    await mockDecisions(context,v=>{
        const poison=v.options.find(a=>a.skill==='cooperative_poison');
        if(poison){
            // Give the same helper two invitations with distinct targets. Only one will be withdrawn.
            const index=seats('awakened_witch').indexOf(v.private.seat);
            return move(poison,{targets:[seats('werewolf')[index]],helpers:seats('villager')});
        }
        if(collaboration ? v.clock.phase!=='collaboration' : v.clock.step!=='wolves')return skipNight(v) ?? mockMove(v);
        actor??=v.private.seat;
        if(v.private.seat!==actor)return;
        windowId=v.clock.window;
        prompts.push(v);
        if(collaboration){
            const invitation=v.options.find(a=>a.action==='decision');
            target??=invitation.target;
            return move(invitation,{choice:'reject'});
        }
        target??=v.private.mutual_wolves.find(n=>n!==actor);
        const pass={tool:'pass',args:{}};
        return prompts.length===1 ? [{tool:'faction_chat',args:{text:'我会放弃。'}},pass] : pass;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-withdrawn-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await replay.promise;
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await openSeat(host,target);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    const completed=()=>accepted.filter(a=>a.seat===actor && a.window_id===windowId);
    for(let i=0;i<150 && !completed().length;i++)await delay(40);
    assert.deepEqual(writes[0].data,writes[1].data);
    assert.equal(rejection,error);
    assert.deepEqual(completed().map(a=>a.action),[collaboration ? 'decision' : 'pass']);
    assert.ok(BigInt(completed()[0].sequence)>BigInt(writes[0].data.sequence));
    assert.equal(prompts.length,2);
    if(collaboration){
        assert.notEqual(completed()[0].decision_id,writes[0].data.decision_id);
        assert.equal(prompts[1].batchesRemaining.reply,2);
    }else{
        // Once the channel disappears, only a charged chat batch would keep it in the budget.
        assert.ok(!('faction_chat' in prompts[1].batchesRemaining));
    }
    assert.equal(prompts[1].feedback.steps[0].state,'unconfirmed');
    assert.match(prompts[1].feedback.steps[0].nextAction,/已失效/);
});

for(const [scenario,title] of [
    ['model','one hosted helper answers two real invitations and surviving wolves open the next discussion'],
    ['hidden','an exhausted helper rejects a new invitation in the same window'],
    ['busy','an exhausted helper retries its second rejection when the first receipt precedes its snapshot'],
]) test(title,{timeout:120000},async t=>{
    const automatic=scenario!=='model';
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await configureTwoWitches(host);
    const roles=new Map(), hands=new Map(), pending=new Map(), accepted=[], discussions=[];
    let nightTwo, previousLeader, helper, droppedDecision, invalidChannel, chatSeat, chatDecision;
    let invalidMessages=0, hiddenDecision;
    const rejections=[], held=[];
    let delayedRoute;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(!pending.has(route))pending.set(route,new Map());
        const hand=hands.get(route);
        if(m.data?.action && hand?.current_game){
            if(scenario==='busy' && m.data.action==='decision' && hand.current_game.seat===helper){
                rejections.push(m.data);
                if(rejections.length===1)delayedRoute=route;
                if(rejections.length===2){
                    delayedRoute=undefined;
                    route.send(JSON.stringify({op:m.op,request_id:m.request_id,ok:false,error:'busy'}));
                    for(const frame of held)route.send(JSON.stringify(frame));
                    return false;
                }
            }
            const offered=hand.actions.find(a=>a.skill_instance_id===m.data.skill_instance_id && a.action===m.data.action);
            pending.get(route).set(m.request_id,{...m.data,seat:hand.current_game.seat,skill:offered?.skill});
        }
    },(m,route)=>{
        if(route===delayedRoute && m.event){held.push(m);return false;}
        if(m.event==='private_snapshot' && m.current_game){
            hands.set(route,m);roles.set(m.current_game.seat,m.current_game.role);
            if(scenario==='hidden' && m.current_game.seat===helper){
                const invitations=m.actions.filter(a=>a.action==='decision');
                if(invitations.length===2){
                    hiddenDecision??=invitations[1].decision_id;
                    route.send(JSON.stringify({...m,actions:m.actions.filter(a=>a.decision_id!==hiddenDecision)}));
                    return false;
                }
            }
        }
        if(m.event==='room_snapshot' && m.current_game?.night===2 && m.current_game.night_step==='wolves'){
            nightTwo=m.window_id;route.send(JSON.stringify({...m,remaining_ms:12000}));return false;
        }
        if(nightTwo && m.event==='calibration' && m.window_id===nightTwo)return false;
        const action=pending.get(route)?.get(m.request_id);
        if(m.ok && action){
            accepted.push(action);
            if(scenario!=='busy' && action.action==='decision' && action.seat===helper && droppedDecision===undefined){
                droppedDecision=action.decision_id;
                route.send(JSON.stringify({...m,ok:false,error:'timeout'}));return false;
            }
        }
    });
    await mockDecisions(context,async v=>{
        const option=name=>v.options.find(a=>a.action===name);
        const poison=v.options.find(a=>a.skill==='cooperative_poison');
        if(v.clock.night===1 && poison){
            previousLeader=Math.min(...[...roles].filter(([,role])=>role==='werewolf').map(([seat])=>seat));
            helper=[...roles].find(([,role])=>role==='villager')[0];
            return move(poison,{targets:[previousLeader],helpers:[helper]});
        }
        if(v.clock.night===2 && poison){
            // The second potion requires two helpers, which opens a real private discussion for this invitation.
            const helpers=poison.helpers.filter(seat=>roles.get(seat)==='werewolf');
            chatSeat=Math.min(...helpers);
            return move(poison,{targets:poison.candidates.slice(0,1),helpers});
        }
        if(v.clock.phase==='collaboration' && option('decision')){
            if(automatic && v.clock.night===1 && v.private.seat===helper){
                assert.equal(v.options.filter(a=>a.action==='decision').length,scenario==='hidden' ? 1 : 2);
                invalidMessages++;
                return move(option('decision'),{choice:'invalid'});
            }
            if(v.private.seat===chatSeat && v.clock.night===2){
                if(invalidMessages<2){
                    const chat=v.options.find(a=>invalidChannel ? a.tool===invalidChannel : a.channel==='collaboration');
                    assert.ok(chat);
                    invalidChannel=chat.tool; chatDecision=chat.decision_id;
                    return move(chat,{text:++invalidMessages===1 ? '   ' : '狼'.repeat(501)});
                }
                const reply=v.options.find(a=>a.action==='decision' && a.decision_id===chatDecision);
                if(reply){
                    const chat=v.options.find(a=>a.tool===invalidChannel);
                    const remaining=v.batchesRemaining.collaboration_chat;
                    if(remaining>0){
                        const messages=remaining===2?['先核对目标。','我可以协助。','请各自确认。']:['收到。','我同意。'];
                        return messages.map(text=>move(chat,{text}));
                    }
                    assert.ok(!chat && v.batchesRemaining.reply>0);
                    return move(reply,{choice:'accept'});
                }
            }
            return v.options.filter(a=>a.action==='decision').map(a=>move(a,{choice:'accept'}));
        }
        if(v.clock.step==='wolves' && v.clock.night===2){
            const chat=v.options.find(a=>a.channel==='faction');
            const attack=v.options.find(a=>a.skill==='wolf_attack');
            if(!attack)return move(option('wait'));
            const ballot=move(attack,{targets:[helper]});
            if(!chat)return ballot;
            discussions.push(v);
            return [move(chat,{text:'我们两个仍在场，先看今晚的目标。'}),ballot];
        }
        if(v.clock.phase==='exile_vote' && option('vote'))return move(option('vote'),{target:null});
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-coop-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    const answers=()=>accepted.filter(a=>a.action==='decision' && a.seat===helper && a.choice===(automatic?'reject':'accept'));
    for(let n=0;n<280 && answers().length<2;n++)await delay(100);
    assert.equal(new Set(answers().map(a=>a.decision_id)).size,2);
    assert.equal(answers().length,2);
    if(scenario!=='busy')assert.equal(droppedDecision,answers()[0].decision_id);
    if(automatic){
        assert.equal(invalidMessages,3);
        if(scenario==='hidden')assert.equal(answers()[1].decision_id,hiddenDecision);
        else {
            assert.equal(rejections.length,3);
            assert.deepEqual(rejections[2],rejections[1]);
        }
        assert.equal(answers()[1].window_id,answers()[0].window_id);
        return;
    }
    // Advance announcement-only windows, preserving every action in the short second wolf window.
    for(let n=0;n<150 && !nightTwo;n++){
        const phase=await host.locator('.live-phase').getAttribute('data-phase');
        if(['dawn','last_words'].includes(phase))await server.advance();
        await delay(100);
    }
    const attacks=()=>accepted.filter(a=>a.skill==='wolf_attack' && a.window_id===nightTwo);
    for(let n=0;n<150 && attacks().length<2;n++)await delay(100);
    const survivors=[...roles].filter(([seat,role])=>role==='werewolf' && seat!==previousLeader).map(([seat])=>seat);
    assert.ok(survivors.includes(discussions[0]?.private.seat));
    assert.ok(discussions[0].roster.some(p=>p.seat===previousLeader && !p.alive));
    assert.deepEqual(attacks().map(a=>a.seat).sort(),survivors.sort());
    const confirmed=()=>accepted.some(a=>a.action==='decision' && a.seat===chatSeat && a.decision_id===chatDecision);
    for(let n=0;n<200 && !confirmed();n++)await delay(60);
    assert.equal(invalidMessages,2);
    assert.deepEqual(accepted.filter(a=>a.seat===chatSeat && a.decision_id===chatDecision && a.action==='game_chat')
        .map(a=>a.text),['先核对目标。','我可以协助。','请各自确认。','收到。','我同意。']);
    assert.ok(confirmed(),'invalid collaboration messages leave the same invitation available to answer');
});

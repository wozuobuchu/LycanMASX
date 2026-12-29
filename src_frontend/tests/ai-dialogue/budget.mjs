import assert from 'node:assert/strict';
import test from 'node:test';
import {gameServer} from '../game-server.mjs';
import {openReleaseBrowser} from '../release-browser.mjs';
import {button,forwardSocket} from '../room-browser.mjs';
import {addSeat,addTemporarySeats,botRow,hostedRoom,mockDecisions,mockMove,tab,watchRoom} from '../hosted-room.mjs';
import {forwardWithReceipts,waitForDecision,seatCheckpoint,delay,move,lastRecall,skipNight,campaignBudgetMove} from '../fixtures/ai-dialogue.mjs';

test('busy signup recovers the same decision over two retry rounds without a fourth model call',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const prompts=[],failures=[],writes=[],sentAt=[],rounds=[];
    let actor,user;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===0){actor=route;user=m.user_id;}
    },async (m,route)=>{
        if(route!==actor || m.data?.action!=='sheriff_candidacy' || !m.data.standing)return;
        // Reads work throughout. Exhaust two whole rounds, then accept the original command.
        writes.push(m.data.sequence);
        sentAt.push(performance.now());
        if(writes.length===4 || writes.length===7){
            const {count,failures,pendingBatch}=await seatCheckpoint(host,user,m.data.window_id);
            rounds.push([count,failures,pendingBatch?.phase]);
        }
        if(writes.length>6)return;
        route.send(JSON.stringify({op:m.op,request_id:m.request_id,ok:false,error:'busy'}));
        return false;
    });
    await mockDecisions(context,async v=>{
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==0)return {tool:'sheriff_candidacy',args:{standing:false}};
        prompts.push(v);
        failures.push((await seatCheckpoint(host,user,v.clock.window)).failures);
        return {tool:'sheriff_candidacy',args:{standing:prompts.length<=2?'invalid':true}};
    });
    await addTemporarySeats(host,6,n=>'offline-backend-retry-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    for(let i=0;i<400 && !accepted.some(a=>a.seat===0 && a.action==='sheriff_candidacy');i++)await delay(40);
    assert.deepEqual(accepted.filter(a=>a.seat===0 && a.action==='sheriff_candidacy').map(a=>a.standing),[true]);
    assert.equal(prompts.length,3);
    assert.deepEqual(failures,[0,1,2]);
    assert.deepEqual(prompts.map(p=>p.clock.requestsRemaining),[9,8,7]);
    assert.equal(writes.length,7);
    assert.deepEqual(rounds,[[3,2,'wire'],[3,2,'wire']]);
    assert.equal(new Set(writes).size,1);
    assert.ok(sentAt[3]-sentAt[2]>=950 && sentAt[6]-sentAt[5]>=1950);
});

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
    await addTemporarySeats(host,6,()=>'offline-all-shared');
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
        assert.ok(retry.options.some(a=>a.tool==='recall'));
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

test('a recall with seven seconds of inference left can finish while a queued retry inside submission time stops',{timeout:90000},async t=>{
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
    async function shorten(seat,remaining=17000){
        const {route,hand}=hands.get(seat);
        clocks.set(route,{window:hand.window_id,end:Date.now()+remaining});
        // A timing-only publication can already be newer than the last private snapshot.
        const latest=latestClock.get(route);
        const version=latest?.window_id===hand.window_id && BigInt(latest.version)>BigInt(hand.version) ? latest.version : hand.version;
        route.send(JSON.stringify({event:'calibration',room_id:hand.room_id,game_id:hand.game_id,
            window_id:hand.window_id,private_stream_id:hand.private_stream_id,version,remaining_ms:remaining}));
        await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    }
    // Expire one grant before fetch. Rebuilding its Worker must not count as a paid retry.
    await host.evaluate(()=>{
        let signupWorker, expired=false;
        const send=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(message.dispatch && this===signupWorker && !expired){
                expired=true;
                return send.call(this,{...message,deadline:0},...args);
            }
            if(message.kind==='decision'){
                const v=JSON.parse(message.observation);
                if(v.private.seat===1 && v.clock.phase==='sheriff_signup'){
                    signupWorker=this;
                    // The first request leaves nine calls. Only its retry can arrive with eight.
                    if(v.clock.requestsRemaining===8){
                        window.releaseSignupRetry=()=>send.call(this,message,...args);
                        return;
                    }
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
        // A pending write cannot clear the two earlier failures until its receipt arrives.
        if(seat===0 && signups[0].length===4)
            await waitForDecision(host,{window:v.clock.window,seat,tool:'append_note',state:'success'});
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
            await shorten(seat,7000);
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
    await addTemporarySeats(host,6,n=>'offline-cutoff-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await host.waitForFunction(()=>!!window.releaseSignupRetry);
    assert.equal(signups[1].length,1,'only hold a retry after a real failed fetch');
    const status=botRow(host,1).getByRole('status');
    await status.filter({hasText:'排队'}).waitFor();
    await shorten(1,7000);
    // Revoking the queue budget must restore the previous error even if the Worker never becomes ready.
    await status.filter({hasText:'厂商请求失败'}).waitFor();
    await host.evaluate(()=>window.releaseSignupRetry());
    await botRow(host,4).getByRole('status').filter({hasText:'请求超时'}).waitFor();
    const declared=(seat,standing)=>accepted.some(a=>a.seat===seat && a.action==='sheriff_candidacy' && a.standing===standing);
    for(let i=0;i<160 && !(declared(0,false) && declared(2,true) && declared(3,true) && declared(5,false));i++)await delay(40);
    assert.equal(signups[0].length,10);
    const final=signups[0][9];
    assert.ok(final.clock.remainingMs>0 && final.clock.remainingMs<=8000,`late follow-up had ${final.clock.remainingMs} ms remaining`);
    for(const {clock} of signups.flat())assert.equal(clock.windowRemainingMs-clock.remainingMs,10000);
    assert.deepEqual(final.options.map(a=>a.tool),['sheriff_candidacy','append_note','update_note','delete_note','set_speech_direction']);
    assert.equal(final.feedback.steps[0].tool,'recall');
    assert.equal(lastRecall(final).entries[0].event.seq,final.recallPage.query.slice('public#'.length));
    assert.equal('recalled' in final,false);
    assert.ok(declared(0,false) && declared(2,true) && declared(3,true));
    const lastSignup=await waitForDecision(host,{window:final.clock.window,seat:0,tool:'sheriff_candidacy',state:'success'});
    assert.equal(lastSignup.requestPurpose,'reserved');
    for(const seat of [2,5]){
        const prompts=signups[seat];
        assert.equal(prompts.length,3,'both notes and recall can still continue before the cutoff');
        assert.equal(prompts[1].feedback.steps[0].state,'failed');
        const note=await waitForDecision(host,{window:final.clock.window,seat,tool:'append_note',state:'success'});
        assert.equal(note.priorFailures,1);
        assert.ok(declared(seat,seat===2));
        const signup=await waitForDecision(host,{window:final.clock.window,seat,tool:'sheriff_candidacy',state:'success'});
        assert.ok(prompts[2].clock.remainingMs>0 && prompts[2].clock.remainingMs<=7000);
        assert.equal(signup.requestPurpose,'reserved');
    }
    assert.equal(signups[1].length,1);
    assert.equal(lateRequests,2,'a dispatched post-recall request stops when the submission period begins');
    assert.ok(['recall','append_note','sheriff_candidacy'].every(tool=>signups[1][0].options.some(a=>a.tool===tool)));
    await server.advanceCurrent(host,final.clock.window);
    const voted=seat=>accepted.some(a=>a.seat===seat && a.action==='vote');
    for(let i=0;i<250 && !(voted(0) && voted(1));i++)await delay(50);
    assert.ok(voted(0) && voted(1));
    assert.equal(votes.length,3);
    assert.ok(['recall','append_note','vote'].every(tool=>votes[0].options.some(a=>a.tool===tool)));
    for(const prompt of votes){
        const saved=prompt.recentEvents?.find(row=>row.source==='public' && row.event.seq===lastRecall(final).entries[0].event.seq);
        assert.deepEqual(saved,lastRecall(final).entries[0],'signup evidence survives window changes and vote retries');
        assert.equal(prompt.clock.recallRounds,0);
        assert.equal(prompt.recallPage,undefined);
    }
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
            assert.deepEqual(v.options.map(a=>a.tool),['sheriff_candidacy','append_note','update_note','delete_note','set_speech_direction']);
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
    await addTemporarySeats(host,6,n=>'offline-replay-'+n);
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
        await server.advanceCurrent(host,signup);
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
    await addTemporarySeats(host,6,n=>'offline-paid-replay-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await syncing.promise;
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,0).getByRole('status').filter({hasText:'等待对局记录同步'}).waitFor();
    assert.deepEqual(submissions,[]);
    if(changeWindow)await server.advanceCurrent(host,windowId);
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
    await addTemporarySeats(host,6,n=>'offline-mandatory-'+n);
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
    await addTemporarySeats(host,6,n=>n===4?'offline-independent':'offline-shared');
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
    queuedRoute.send(JSON.stringify({...queuedHand,event:'calibration',remaining_ms:cooldownMs+18000}));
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

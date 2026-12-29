import assert from 'node:assert/strict';
import test from 'node:test';
import { canDispatch, LISTEN_COOLDOWN_MS, requestPurpose } from '../../src/ai/budget.ts';
import { listeningDelay, observeListening, restoreListening } from '../../src/ai/listening.ts';
import { refreshMoveDeadlines, requestMove } from '../../src/ai/decision/scheduler.ts';
import { mergeHistory } from '../../src/session/history.ts';
import { editNotebook, emptyNotebook } from '../../src/storage/notebook.ts';
import { startBatch } from '../../src/ai/batch.ts';
import { DecisionRunner } from '../../src/ai/decision-runner.ts';
import { requestDecision } from '../../src/ai/seat/decision.ts';
import { GameMemory } from '../../src/ai/game-memory.ts';
import { WindowState } from '../../src/ai/seat-state.ts';
import { checkpoint, restoreMemory, restoreWindow } from '../../src/ai/decision-recovery.ts';
import { actionMenu } from '../../src/ai/action-menu.ts';
import { discussionAt } from '../../src/ai/discussion.ts';
import { waitingFor, wakeDelay } from '../../src/ai/wake.ts';
import { player, decision, chat, ballotCall } from './fixtures.mjs';

test('each key has 64 slots and a queued ballot sees its remaining request budget when a slot expires',async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    t.mock.method(performance,'now',()=>Date.now());
    const previous=Object.getOwnPropertyDescriptor(globalThis,'Worker');
    const started=new Map();
    class ModelWorker {
        postMessage(request){
            if (request.dispatch || request.calibration) return;
            this.timeoutMs=request.timeoutMs;
            started.set(request.observation,this);
            this.onmessage({data:{ready:true}});
            this.onmessage({data:{dispatched:true}});
        }
        terminate(){this.stopped=true;}
    }
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:ModelWorker});
    const controller=new AbortController();
    t.after(()=>{
        controller.abort();
        if(previous)Object.defineProperty(globalThis,'Worker',previous);
        else delete globalThis.Worker;
    });
    const end=performance.now()+15000;
    let calibrated=end;
    const observed=new Map();
    const launch=(label,deadline,apiKey='shared-clock')=>requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey,reasoningEffort:'low'},
        deadline,controller.signal,remaining=>{observed.set(label,remaining);return label;},()=>{});
    const stale=launch('旧窗口',()=>calibrated);
    for(let i=1;i<64;i++)launch('同桌'+i,()=>end);
    assert.equal(started.size,64);
    const ballot=launch('等候投票',()=>end-4000);
    const other=launch('另一密钥',()=>end,'other-clock');
    assert.equal(started.size,65);
    started.get('另一密钥').onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await other).ok,true);
    assert.equal(started.has('等候投票'),false);
    calibrated=performance.now()+10040;
    refreshMoveDeadlines();
    t.mock.timers.tick(40);
    await Promise.resolve();
    assert.equal(started.get('旧窗口').stopped,true,'the expired Worker must release its credential slot');
    assert.ok(started.has('等候投票'),'the queued ballot must start while it can still be submitted');
    assert.equal(observed.get('等候投票'),960);
    assert.equal(started.get('等候投票').timeoutMs,960);
    started.get('等候投票').onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await stale).reason,'timeout');
    assert.equal((await ballot).ok,true);
    const speechEnd=performance.now()+143000;
    const long=launch('长发言',()=>speechEnd,'long');
    assert.equal(started.get('长发言').timeoutMs,133000);
    t.mock.timers.tick(132999);
    assert.ok(!started.get('长发言').stopped);
    started.get('长发言').onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await long).ok,true);
    await Promise.resolve();
    for(const [available,budget] of [[210000,200000],[180000,170000],[75000,65000],[60000,50000],[16000,6000],[10001,1]]){
        const end=performance.now()+available;
        const primary=launch('发言',()=>end);
        assert.equal(observed.get('发言'),budget);
        assert.equal(started.get('发言').timeoutMs,budget);
        t.mock.timers.tick(budget);
        assert.equal((await primary).reason,'timeout');
        assert.equal(started.get('发言').stopped,true);
        assert.equal(await launch('补发',()=>end),null);
        assert.ok(!started.has('补发'));
    }
});

test('listeners coalesce public speech across handoffs and restore only their own unspent cooldown',()=>{
    const p=player([{action:'sheriff_candidacy',standing:[false]}]), board=p.room.current_game;
    Object.assign(board,{phase:'sheriff_speech',speaker:0,candidates:[0,2,3]});
    const rows=[], observe=prior=>observeListening(p,rows,prior);
    const push=(event,live=true,stream='public')=>rows.push({stream,live,event:{seq:String(rows.length+1),window_id:p.room.window_id,...event}});
    const line={event:'chat',channel:'game',sender:'33',seat:3,text:'发言'};
    push(line,false);
    const first=observe();
    const opened=()=>push({event:'window_opened',phase:board.phase,day:board.day,night:board.night,speaker:board.speaker});
    opened();
    push({...line,sender:p.self.user_id,seat:2});
    push({...line,channel:'spectator'});
    push({...line,channel:'faction'},true,'private');
    board.candidates.reverse();
    const idle=observe(first);
    assert.equal(listeningDelay(idle,0),undefined);
    push(line);
    const ready=observe(idle);
    assert.equal(listeningDelay(ready,0),0);
    const paid={...ready,pending:false,lastSent:1000};
    assert.equal(listeningDelay(observe(paid),100000),undefined);
    push(line);
    const waiting=observe(paid);
    p.room.window_id=board.window_id='9';board.speaker=3;
    opened();
    push(line);
    const restored=restoreListening(JSON.parse(JSON.stringify(observe(waiting))));
    assert.equal(listeningDelay(restored,1000+LISTEN_COOLDOWN_MS-1),1);
    assert.equal(listeningDelay(restored,1000+LISTEN_COOLDOWN_MS),0);
    assert.equal(listeningDelay(restored,100000),0);
    assert.equal(listeningDelay(observe(),1000),0,'an independent listener can act immediately');
    assert.equal(restoreListening({...restored,through:'invalid'}),undefined);
    board.speaker=2;opened();
    assert.equal(observe(restored),undefined);
    board.speaker=3;p.room.window_id=board.window_id='11';opened();
    assert.equal(observe().pending,false,'old speeches do not wake a former speaker');
    assert.equal(observe(restored).pending,false,'an offline turn clears earlier evidence');
    push(line,false);
    assert.equal(listeningDelay(observe(restored),1001),0,'the first line after an offline turn bypasses the old cooldown');
    push(line);
    board.speaker=0;p.room.window_id=board.window_id='12';opened();
    assert.equal(observe().pending,true,'speech and handoff can first arrive together');
    board.phase='tie_speech';board.vote={kind:'sheriff',round:2,candidates:[0,2]};
    assert.equal(observe(restored).pending,false);
    board.phase='sheriff_vote';
    assert.equal(observe(restored),undefined);
});

test('a listener wakes on actual reveals, deaths, candidate and interrupt permission changes',()=>{
    const duel={action:'use_skill',skill:'duel',skill_instance_id:'1',candidates:[0,3],min_targets:1,max_targets:1};
    const p=player([duel]), board=p.room.current_game;
    p.room.public_seq='4';
    Object.assign(board,{phase:'day_speech',speaker:0});
    const initial=observeListening(p,[]);
    board.speaker=3;board.window_id=p.room.window_id='9';
    duel.candidates.reverse();duel.skill_instance_id='2';
    assert.equal(observeListening(p,[],initial).pending,false);
    for(const change of [
        ()=>board.participants[0].role='seer',
        ()=>board.participants[0].alive=false,
        ()=>duel.candidates.pop(),
        ()=>p.self.actions.push({action:'use_skill',skill:'self_destruct'}),
        ()=>p.self.actions.pop(),
        ()=>board.candidates.push(1),
        ()=>p.self.actions.push({action:'sheriff_candidacy',standing:[false]}),
    ]){
        const before=observeListening(p,[]);
        change();
        assert.equal(observeListening(p,[],before).pending,true);
    }
    const missed={stream:'public',live:false,event:{event:'chat',channel:'game',sender:'44',seat:0,seq:'5'}};
    assert.equal(observeListening(p,[missed],observeListening(p,[])).pending,true);
    board.phase='night_actions';
    assert.equal(observeListening(p,[missed],initial),undefined);
});

test('each dispatch purpose uses the same clock, failure and per-window limits',()=>{
    assert.equal(requestPurpose(0,0,false,false),'first');
    assert.equal(requestPurpose(1,0,false,false),'followup');
    assert.equal(requestPurpose(2,0,true,false),'reserved');
    assert.equal(requestPurpose(0,1,true,false),'correction');
    assert.equal(requestPurpose(2,1,true,false),'reserved');
    assert.equal(requestPurpose(2,1,false,false),'correction');
    assert.equal(requestPurpose(1,0,true,true),'replacement');
    for(const purpose of ['first','followup','reserved','correction','replacement']){
        const at=(count,failures,time)=>canDispatch({purpose,count,failures},time);
        assert.equal(at(9,2,10001),true);
        assert.equal(at(9,2,10000),false);
        assert.equal(at(9,2,0),false);
        assert.equal(at(10,0,60000),false);
        assert.equal(at(0,3,60000),false);
    }
});

test('the submission cutoff cancels unpaid grants, stops inference and preserves dispatch accounting',async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    t.mock.method(performance,'now',()=>Date.now());
    const original=Object.getOwnPropertyDescriptor(globalThis,'Worker'), workers=[];
    class ModelWorker {
        constructor(){workers.push(this);}
        postMessage(message){
            if(message.dispatch && !this.hold)this.sent=true;
            if(message.checkDispatch && this.hold)this.onmessage({data:{dispatchExpired:true}});
        }
        terminate(){this.stopped=true;}
    }
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:ModelWorker});
    const controller=new AbortController();
    t.after(()=>{
        controller.abort();
        if(original)Object.defineProperty(globalThis,'Worker',original);else delete globalThis.Worker;
    });
    const start=(remaining,onStart=()=>true,budget={count:1,failures:1,purpose:'correction'})=> {
        const end=performance.now()+remaining;
        return requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey:'clock',reasoningEffort:'off'},
            ()=>end,controller.signal,()=>'retry',onStart,budget);
    };
    assert.equal(await start(10000),null);
    assert.equal(workers.length,0);
    const paid=start(10001), unpaid=Array.from({length:64},()=>start(10001));
    assert.equal(workers.length,64);
    workers[0].onmessage({data:{ready:true}});
    workers[0].onmessage({data:{dispatched:true}});
    t.mock.timers.tick(1);
    workers[1].onmessage({data:{ready:true}});
    assert.deepEqual(await Promise.all(unpaid.slice(0,63)),Array(63).fill(null));
    assert.deepEqual(await unpaid[63],{ok:false,reason:'timeout',detail:'排队超时'});
    assert.deepEqual(workers.filter(w=>w.sent),[workers[0]]);
    assert.equal(workers[0].stopped,true);
    workers[0].onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await paid).reason,'timeout');
    let count=9;
    const held=start(10001,()=>{count++;return ()=>count--;});
    const worker=workers.at(-1);
    worker.hold=true;
    worker.onmessage({data:{ready:true}});
    assert.equal(count,10);
    t.mock.timers.tick(1);
    assert.equal(await held,null);
    assert.equal(count,9);
    assert.equal(worker.sent,undefined);
    const first={count:0,failures:0,purpose:'first'};
    assert.equal(await start(9999,undefined,first),null);
    assert.equal(await start(10000,undefined,first),null);
    const onTime=start(10001,undefined,first);
    const exact=workers.at(-1);
    exact.onmessage({data:{ready:true}});
    assert.equal(exact.sent,true);
    exact.onmessage({data:{dispatched:true}});
    exact.onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await onTime).ok,true);
    const late=start(10001,undefined,{count:1,failures:0,purpose:'reserved'});
    const delayed=workers.at(-1);
    t.mock.timers.tick(2);
    assert.equal(await late,null);
    assert.equal(delayed.sent,undefined);
    for(const data of [{ok:true,calls:[ballotCall]},{ok:false,status:401,detail:'late error'}]){
        const slow=start(10001);
        const stale=workers.at(-1);
        stale.onmessage({data:{ready:true}});
        stale.onmessage({data:{dispatched:true}});
        t.mock.timers.setTime(Date.now()+1);
        stale.onmessage({data});
        assert.equal((await slow).reason,'timeout','a late message must not win a race against the timer');
    }
    // A second calibration cannot revive a grant that has already reached its cutoff.
    let deadline=performance.now()+10010;
    const delayedAck=requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey:'late-ack',reasoningEffort:'off'},
        ()=>deadline,controller.signal,()=>'late ack',()=>true);
    const granted=workers.at(-1);
    granted.onmessage({data:{ready:true}});
    t.mock.timers.tick(10);
    deadline+=2000;
    refreshMoveDeadlines();
    granted.onmessage({data:{dispatched:true}});
    assert.equal(granted.stopped,true);
    assert.equal((await delayedAck).reason,'timeout');
    const limited=start(10001), throttled=workers.at(-1);
    throttled.onmessage({data:{ready:true}});
    throttled.onmessage({data:{dispatched:true}});
    t.mock.timers.setTime(Date.now()+1);
    throttled.onmessage({data:{ok:false,status:429,retryAfterMs:500,detail:'late throttle'}});
    assert.equal((await limited).reason,'timeout');
    const next=start(10050);
    assert.equal(workers.at(-1),throttled,'a late 429 still cools down the credential');
    t.mock.timers.tick(500);
    assert.equal((await next).detail,'排队超时');
    // Fetch may already be running when a disconnect beats the Worker's confirmation to the page.
    const disconnect=new AbortController(), end=performance.now()+12000;
    const lostAck=requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey:'disconnect',reasoningEffort:'off'},
        ()=>end,disconnect.signal,()=>'last slot',()=>{count++;return ()=>count--;},{count,failures:0,purpose:'followup'});
    const inFlight=workers.at(-1);
    inFlight.onmessage({data:{ready:true}});
    assert.equal(inFlight.sent,true);
    disconnect.abort();
    assert.equal((await lostAck).ok,false);
    assert.equal(count,10);
    assert.equal(canDispatch({count,failures:0,purpose:'followup'},12000),false);
});

test('overlapping 429s preserve the longest cooldown for that credential while another seat can start',async t=>{
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,'Worker'), waiting=[];
    class ModelWorker {
        postMessage(request){if(request.dispatch)return; assert.equal(request.observation, '本席投票 '+request.timeoutMs); waiting.push(this);this.onmessage({data:{ready:true}});}
        terminate(){}
    }
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:ModelWorker});
    t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'Worker',descriptor);else delete globalThis.Worker;});
    const controller=new AbortController();
    t.after(()=>controller.abort());
    const end=performance.now()+12000;
    const launch=(key,deadline=()=>end,onStart=()=>{})=>requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey:key,reasoningEffort:'off'},
        deadline,controller.signal,remainingMs=>'本席投票 '+remainingMs,onStart);
    const long=launch('mock-shared'), short=launch('mock-shared');
    assert.equal(waiting.length,2);
    for (const [worker,ms] of [[waiting[0],500],[waiting[1],0]])
        worker.onmessage({data:{ok:false,detail:'限流或额度不足',status:429,retryAfterMs:ms}});
    await Promise.all([long,short]);
    const started=Promise.withResolvers();
    const early=performance.now()+10050;
    const expired=launch('mock-shared',()=>early);
    let deadline=end;
    const shortened=launch('mock-shared',()=>deadline);
    const next=launch('mock-shared',undefined,started.resolve), other=launch('mock-other');
    deadline=performance.now();
    assert.equal(waiting.length,3);
    waiting[2].onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await other).ok,true);
    assert.deepEqual(await expired,{ok:false,reason:'timeout',detail:'排队超时'});
    assert.equal(waiting.length,3,'a queued job cannot spend a request during the longer cooldown');
    await started.promise;
    assert.equal((await shortened).reason,'timeout','a clock calibration can expire a queued call');
    assert.equal(waiting.length,4);
    waiting[3].onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await next).ok,true,'a still-valid queued ballot gets its first real attempt after cooldown');
});

test('a lost feed blocks queued dispatch, preserves the paid cutoff and acknowledges only sent notices',async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    t.mock.method(performance,'now',()=>Date.now());
    const original=Object.getOwnPropertyDescriptor(globalThis,'Worker');
    let worker;
    class ModelWorker {
        constructor(){worker=this;}
        postMessage(message){
            if(message.observation)this.input=JSON.parse(message.observation);
            if(message.dispatch)this.authorized=true;
        }
        terminate(){this.stopped=true;}
    }
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:ModelWorker});
    t.after(()=>{
        if(original)Object.defineProperty(globalThis,'Worker',original);
        else delete globalThis.Worker;
    });
    const pair=player([decision('1')]), state=new WindowState('8'), memory=new GameMemory('');
    const notice={window:'7',batchId:'a',index:0,tool:'vote',reason:'disconnected',state:'expired',detail:'stale_window'};
    memory.feedback={window:'7',transportIssues:[notice]};
    const session={online:true,pair,history:[],client:{async history(){return [];}},deadline:21000};
    let charged=0;
    const launch=async()=>{
        Object.assign(session,{online:true,pair,deadline:21000});
        const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
        t.after(()=>runner.cancel());
        const result=requestDecision(runner,{config:{provider:'deepseek',model:'mock',apiKey:'offline-clock',reasoningEffort:'off'},
            menu:[...pair.self.actions],permit:state.budget(),passive:false,count:n=>{charged+=n;}});
        await new Promise(resolve=>setImmediate(resolve));
        assert.deepEqual(worker.input.feedback.transportIssues,[notice]);
        return {result,disconnect(){
            Object.assign(session,{online:false,pair:null,deadline:null});
            runner.notify();refreshMoveDeadlines();
        }};
    };
    const queued=await launch();
    queued.disconnect();
    worker.onmessage({data:{ready:true}});
    assert.equal(await queued.result,undefined);
    assert.equal(worker.authorized,undefined);
    const refused=await launch();
    worker.onmessage({data:{ready:true}});
    worker.onmessage({data:{dispatchExpired:true}});
    assert.equal(await refused.result,undefined);
    assert.equal(charged,0);
    assert.deepEqual(memory.feedback.transportIssues,[notice]);
    const changed=await launch();
    worker.onmessage({data:{ready:true}});
    worker.onmessage({data:{dispatched:true,sentAt:performance.timeOrigin+performance.now()}});
    // The new snapshot can become visible before the seat processes its cancellation.
    session.pair={...pair,room:{...pair.room,window_id:'9'}};
    worker.onmessage({data:{ok:false,reason:'timeout',detail:'timeout'}});
    assert.equal((await changed.result).error.reason,'timeout');
    assert.equal(state.timing,undefined);
    memory.feedback={window:'7',transportIssues:[notice]};
    const sent=await launch();
    worker.onmessage({data:{ready:true}});
    const sentAt=performance.timeOrigin+performance.now();
    t.mock.timers.tick(125);
    worker.onmessage({data:{dispatched:true,sentAt}});
    sent.disconnect();
    assert.equal(memory.feedback.transportIssues,undefined);
    assert.equal(charged,2);
    t.mock.timers.tick(9874);
    assert.equal(worker.stopped,undefined);
    t.mock.timers.tick(1);
    assert.equal((await sent.result).error.reason,'timeout');
    assert.deepEqual(state.timing,{count:1,lastMs:10000,totalMs:10000});
    assert.equal(state.attempts,2);
});

test('a queued request yields its uncharged slot when missing evidence arrives before Worker authorization',async t=>{
    const original=Object.getOwnPropertyDescriptor(globalThis,'Worker');
    let worker;
    class ModelWorker {
        constructor(){worker=this;}
        postMessage(message){
            if(message.observation)this.input=JSON.parse(message.observation);
            if(message.dispatch)this.approved=true;
        }
        terminate(){}
    }
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:ModelWorker});
    t.after(()=>{
        if(original)Object.defineProperty(globalThis,'Worker',original);
        else delete globalThis.Worker;
    });
    const row=(n,event='chat',stream='public')=>({stream,event:{event,seq:String(n),channel:'game',window_id:'8',text:'msg-'+n}});
    const full=[row(1,'window_opened'),...Array.from({length:50},(_,i)=>row(i+2)),row(52,'death')];
    for(const stream of ['public','private']){
        const pair=player([decision('1')]);
        Object.assign(pair.room,{public_seq:'52',room_id:'17',version:'22'});
        pair.self.private_seq='52';
        const history=full.filter(r=>r.event.seq!=='40').map(r=>({...r,stream}));
        if(stream==='private'){
            const prefix=Array.from({length:699},(_,i)=>row(BigInt.asUintN(64,BigInt(i-698)),'chat',stream));
            history.unshift(...prefix);
        }
        const session={online:true,pair,history,client:{},deadline:performance.now()+20000};
        const memory=new GameMemory('seat'), state=new WindowState('8');
        let charged=0;
        const submit=()=>{
            const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
            const work=requestDecision(runner,{
                config:{provider:'deepseek',model:'mock',apiKey:'offline',reasoningEffort:'off'},
                menu:[...pair.self.actions],permit:state.budget(),passive:false,
                count:n=>{charged+=n;},
            });
            t.after(()=>runner.cancel());
            return work;
        };
        const old=submit();
        const events=()=>worker.input.history.find(h=>h.source===stream).recent;
        assert.ok(!events().some(e=>e.seq==='40'));
        if(stream==='public')assert.equal(events().at(-1).observed_window,null);
        session.history=mergeHistory(session.history,[row(40,'chat',stream)],()=>undefined);
        if(stream==='private')assert.equal(session.history.length,history.length);
        worker.onmessage({data:{ready:true}});
        assert.ok(!worker.approved);
        assert.equal(await old,undefined);
        assert.deepEqual([charged,state.attempts],[0,0]);

        const fresh=submit();
        assert.ok(events().some(e=>e.seq==='40'));
        if(stream==='public')assert.equal(events().at(-1).observed_window,'8');
        session.history=mergeHistory(session.history,[row(53,'member_joined')],()=>undefined);
        worker.onmessage({data:{ready:true}});
        assert.equal(worker.approved,true);
        assert.deepEqual([charged,state.attempts],[1,1]);
        worker.onmessage({data:{dispatchExpired:true}});
        await fresh;
        assert.deepEqual([charged,state.attempts],[0,0]);
    }
});

test('a replayed collaboration cannot invite a second reply but a missed peer line reopens its own group',()=>{
    const p=player([chat('1'),chat('2'),decision('3')]), memory=new GameMemory('one'), state=new WindowState('8');
    const line=(seq,id)=>({stream:'private',live:false,event:{
        event:'chat',channel:'collaboration',sender:'33',window_id:'8',decision_id:id,seq,
    }});
    const history=[line('1','1'),line('3','2')];
    const menu=()=>actionMenu(p,{history},memory,state);
    assert.deepEqual(menu(),[decision('3')]);
    const pack=player([{action:'game_chat',channel:'faction'}]);
    pack.room.window_id='7';
    memory.discussion=discussionAt(pack,[],900);
    assert.deepEqual(menu(),[decision('3')],'earlier wolf chat cannot reopen an unrelated recovered invitation');
    assert.equal(wakeDelay(p,history,[chat('1'),chat('2')],memory,state,24000),undefined);
    assert.equal(wakeDelay(p,[{...history[0],live:true}],[chat('1')],memory,state,1000),19900);
    memory.discussion=discussionAt(p,history,1000);
    assert.deepEqual(menu(),[decision('3')]);
    history.splice(1,0,line('2','2'));
    assert.deepEqual(menu(),[chat('2'),decision('3')]);
    memory.discussion=discussionAt(p,history,21000,memory.discussion,['collaboration_chat_2']);
    state.history.rounds.set('request','failed');
    memory.feedback={window:'8',requestFailed:true};
    assert.deepEqual(menu(),[chat('2'),decision('3')]);
    state.history.rounds.set('request','success');
    state.followUpReserved=true;
    memory.feedback={window:'8',steps:[{tool:'recall',state:'success'}]};
    assert.deepEqual(menu(),[chat('2'),decision('3')]);
    state.waitingFor=['decision/3'];
    assert.deepEqual(menu(),[decision('3')]);
    state.waitingFor=undefined;
    memory.feedback={window:'8',steps:[{tool:'collaboration_chat_2',state:'success'}]};
    assert.deepEqual(menu(),[decision('3')]);
    state.followUpReserved=false;
    memory.discussion=discussionAt(p,history,41000,memory.discussion,['collaboration_chat_1']);
    memory.feedback={window:'8',steps:[{tool:'collaboration_chat_1',state:'failed'}]};
    assert.deepEqual(menu(),[chat('1'),decision('3')]);
});

test('both private channels share a clock, and a reservation alone cannot wake a waiting seat',()=>{
    const faction={action:'game_chat',channel:'faction'}, menu=[decision('1'),chat('1'),faction], p=player(menu);
    p.self.chat.faction='write';
    const memory=new GameMemory('one'), state=new WindowState('8');
    const rows=[], wait={tool:'wait',state:'success'};
    const add=(seq,fields)=>rows.push({stream:'private',event:{event:'chat',channel:'faction',sender:'33',window_id:'8',seq,...fields}});
    const delay=now=>wakeDelay(p,rows,menu,memory,state,now);
    assert.equal(delay(1000),0);
    add('4',{});
    memory.discussion=discussionAt(p,rows,1000);
    state.followUpReserved=true;
    const steps=[{tool:'recall',state:'failed'},wait];
    memory.feedback={window:'8',steps};
    state.waitingFor=waitingFor(menu,steps);
    assert.deepEqual(state.waitingFor,['decision/1']);
    add('5',{sender:'22'});add('6',{window_id:'7'});
    add('7',{channel:'collaboration',decision_id:'2'});
    assert.equal(delay(90000),undefined);
    add('8',{channel:'collaboration',decision_id:'1'});
    assert.equal(delay(9000),12000);
    add('9',{});
    assert.equal(delay(20999),1);
    assert.equal(delay(21000),0);
    const saved=JSON.parse(JSON.stringify(checkpoint(memory,state)));
    const restored=restoreMemory('one',saved,memory.feedback), window=restoreWindow('8',saved,[]);
    assert.equal(wakeDelay(p,rows,menu,restored,window,13000),8000);
    assert.equal(wakeDelay(p,rows,menu,restored,window,23000),0);
    restored.discussion=discussionAt(p,rows,23000);
    assert.equal(wakeDelay(p,rows,menu,restored,window,50000),undefined);
    assert.equal(wakeDelay(p,rows,[...menu,decision('2')],restored,window,23001),0);
    assert.equal(wakeDelay(p,rows,menu,new GameMemory('second'),new WindowState('8'),1001),0);
    assert.equal(wakeDelay(p,rows,[faction],new GameMemory('first'),new WindowState('8'),1001),undefined);
});

test('only a reopened attack can bypass a successful wait without peer news',()=>{
    const attack={action:'use_skill',skill:'wolf_attack',skill_instance_id:'51'};
    const faction={action:'game_chat',channel:'faction'}, menu=[attack,faction,{action:'pass'}];
    const p=player(menu), memory=new GameMemory('wolf'), state=new WindowState('8');
    const wait={tool:'wait',state:'success'};
    memory.discussion=discussionAt(p,[],100);
    state.waitingFor=waitingFor(menu,[wait]);
    state.followUpReserved=true;
    assert.equal(wakeDelay(p,[],menu,memory,state,40000),undefined);
    p.self.current_game.wolf_attack_votes=[{seat:3,target:null}];
    assert.equal(wakeDelay(p,[],menu,memory,state,5000),15100);
    memory.discussion=discussionAt(p,[],20100);
    state.waitingFor=waitingFor(menu,[{tool:'use_skill_51',state:'success'},wait]);
    assert.equal(wakeDelay(p,[],[faction],memory,state,20101),undefined);
    assert.equal(wakeDelay(p,[],menu,memory,state,20101),0);
    state.waitingFor=waitingFor(menu,[{tool:'faction_chat',state:'success'}]);
    assert.equal(wakeDelay(p,[],menu,memory,state,20101),0);
    state.followUpReserved=false;
    assert.equal(wakeDelay(p,[],[faction],memory,state,50101),undefined);
});

for(const pairing of [true,false]) test('a frozen recall '+(pairing?'survives a same-window public half':'stops during a real history replay'),async t=>{
    const pair=player([chat('1')]), memory=new GameMemory(''), state=new WindowState('8');
    pair.room.version='10';pair.room.public_seq='0';pair.self.private_seq='0';
    const held=Promise.withResolvers(), started=Promise.withResolvers();
    const client={async history(){started.resolve();await held.promise;return [];}};
    const session={online:true,pair,history:[],client,deadline:performance.now()+60000,historyPending:false};
    const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
    t.after(()=>{held.resolve();runner.cancel();});
    const calls=['recall','wait'].map((tool,index)=>({tool,id:String(index),index,batchId:'read',args:{query:'发言'}}));
    const work=runner.execute(startBatch('8',calls,[{action:'recall'},{action:'wait'}]),undefined,false);
    await started.promise;
    session.historyPending=true;
    session.awaitingPermissionsOnly=pairing;
    runner.notify();
    held.resolve();
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(state.pendingBatch?.remaining[0]?.tool,'wait','the next tool must await the paired hand');
    session.historyPending=session.awaitingPermissionsOnly=false;
    runner.notify();
    const result=await work;
    assert.deepEqual(result.steps.map(s=>s.state),[pairing?'success':'failed','success']);
    assert.equal(state.followUpReserved,pairing);
});

for(const alreadyBusy of [false,true]) test('a new invitation releases a pending note during wait with '+
    (alreadyBusy?'an earlier invitation':'only private chat'),async t=>{
    const menu=alreadyBusy?[chat('1'),decision('1')]:[chat('1')];
    const pair=player(menu), memory=new GameMemory(''), state=new WindowState('8');
    const held=Promise.withResolvers(), started=Promise.withResolvers();
    const recordings={async writeNote(_game,_stream,window,step,edit){
        started.resolve();
        await held.promise;
        return editNotebook(emptyNotebook(),window,step,edit);
    }};
    const session={online:true,pair,history:[],client:{recordings},deadline:performance.now()+60000};
    const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
    t.after(()=>{held.resolve();runner.cancel();});
    memory.discussion=discussionAt(pair,[],1000);
    const offered=[...menu,{action:'append_note'},{action:'wait'}];
    const calls=['append_note','wait'].map((tool,index)=>({tool,id:String(index),index,batchId:'notes',args:{text:'先听意见'}}));
    const work=runner.execute(startBatch('8',calls,offered),undefined,false);
    await started.promise;
    session.pair=player([...menu,decision('2')]);
    runner.notify();
    const result=await Promise.race([work,new Promise(resolve=>setImmediate(resolve))]);
    assert.deepEqual(result?.steps.map(s=>s.state),['note_pending','success']);
    state.waitingFor=waitingFor(offered,result.steps);
    assert.equal(wakeDelay(session.pair,[],session.pair.self.actions,memory,state,1001),0);
    held.resolve();
    assert.equal((await result.pending.work)[0].state,'success');
});

test('rehosting preserves unread pack chat across night windows and below the last delivered sequence',()=>{
    const menu=[{action:'game_chat',channel:'faction'}], p=player(menu);
    p.self.chat.faction='write';
    const memory=new GameMemory('pack'), state=new WindowState('8');
    const line=seq=>({stream:'private',live:false,event:{event:'chat',channel:'faction',seq,window_id:'8',sender:'33'}});
    memory.discussion=discussionAt(p,[line('4'),line('6')],1000);
    const rows=[line('4'),line('5'),line('6')];
    const restore=()=>restoreMemory('pack',JSON.parse(JSON.stringify(checkpoint(memory,state))));
    assert.equal(wakeDelay(p,rows,menu,restore(),state,9000),12000);
    memory.discussion=discussionAt(p,rows,21000,memory.discussion);
    assert.equal(wakeDelay(p,rows,menu,restore(),state,50000),undefined);
    p.room.window_id=p.room.current_game.window_id='9';
    const next=new WindowState('9');
    assert.equal(wakeDelay(p,rows,menu,restore(),next,29000),undefined);
    const arrived=line('7');arrived.event.window_id='9';
    rows.push(arrived);
    assert.equal(wakeDelay(p,rows,menu,restore(),next,29000),12000);
    assert.equal(wakeDelay(p,rows,menu,restore(),next,41000),0);
    assert.equal(wakeDelay(p,rows,menu,new GameMemory('first'),next,41000),undefined);
});

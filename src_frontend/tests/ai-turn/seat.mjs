import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { DecisionRunner } from '../../src/ai/decision-runner.ts';
import { automaticMove } from '../../src/ai/automatic-move.ts';
import { mergeFeedback, noteFeedback } from '../../src/ai/decision-feedback.ts';
import { readCheckpoint, readFeedback, restoreMemory, restoreWindow } from '../../src/ai/decision-recovery.ts';
import { automaticBatch } from '../../src/ai/execution/handoff.ts';
import { requestDecision } from '../../src/ai/seat/decision.ts';
import { deliveryState, nextStep, reviewRequest } from '../../src/ai/seat/schedule.ts';
import { GameMemory } from '../../src/ai/game-memory.ts';
import { WindowState } from '../../src/ai/seat-state.ts';
import { observation } from '../../src/ai/turn.ts';
import { ballotCall, chat, decision, player } from './fixtures.mjs';

function seat(actions=[decision('1')]) {
    const pair=player(actions);
    return {pair,session:{history:[],deadline:21000,pair,online:true},state:new WindowState('8'),
        memory:new GameMemory('seat'),now:1000,remainingMs:20000,disabled:false,wrongVersion:false};
}

test('delivery readiness is independent of a paid decision and the automatic reconnect budget',()=>{
    const {session}=seat();
    assert.equal(deliveryState(session),'ready');
    session.historyPending=true;
    assert.equal(deliveryState(session),'syncing');
    session.deliveryIssue='busy';
    assert.equal(deliveryState(session),'backoff');
    session.online=false;
    session.retryScheduled=true;
    assert.equal(deliveryState(session),'disconnected');
    session.retryScheduled=false;
    assert.equal(deliveryState(session),'stopped');
});

test('a finishing hand can replace an online request but cannot displace a resuming request',()=>{
    const {pair,session,memory,state,now}=seat([{action:'pass'}]);
    const request={requestStarted:true,offered:[decision('1')]};
    const review=()=>reviewRequest(request,pair,session,memory,state,now);
    assert.equal(review(),'rebuild');
    request.resumingRequest=true;
    assert.equal(review(),'refresh');
    assert.equal(nextStep({pair,session,memory,state,now,remainingMs:20000}).reason,'handoff');
});

test('a forced decline preempts inference and leaves independent decisions playable',()=>{
    const original=decision('0'), other=decision('1');
    const input=seat([original,other]);
    const {pair,session,state,memory,now}=input;
    assert.equal(nextStep(input).kind,'request');
    const lost={...original,choices:['reject'],min_targets:0,max_targets:0,candidates:[]};
    pair.self.actions=[other,lost];
    const review=()=>reviewRequest({requestStarted:true,offered:[original,other]},pair,session,memory,state,now);
    assert.equal(review(),'rebuild');
    session.historyPending=true;
    assert.equal(review(),'refresh');
    session.historyPending=false;
    const step=nextStep({...input,remainingMs:500});
    assert.equal(step.kind,'automatic');
    assert.deepEqual(step.menu,[lost]);
    assert.deepEqual(automaticMove(pair,step.menu).args,{choice:'reject',targets:[]});
    assert.equal(state.attempts,0);
    state.consumed.set('decision/0',undefined);
    assert.deepEqual(nextStep(input).menu,[other]);
    assert.equal(nextStep(input).kind,'request');
});

test('skill scheduling requires enough distinct targets and helpers but keeps real zero-target choices',()=>{
    const shot={...decision('2'),skill:'shoot',candidates:[]};
    const skill={action:'use_skill',skill:'exchange_targets',skill_instance_id:'2',candidates:[0,0,null],min_targets:2,max_targets:2};
    const poison={...skill,skill:'cooperative_poison',skill_instance_id:'3',min_targets:1,max_targets:1,helper_count:2,helpers:[1]};
    const pass={action:'pass'};
    for(const action of [shot,{...decision('3'),choices:['reject'],min_targets:0,max_targets:0,candidates:[]}]){
        const input=seat([action]);
        input.pair.room.current_game.phase='death_skill';
        assert.equal(nextStep(input).kind,'automatic');
    }
    const input=seat([skill,poison,pass]);
    input.pair.room.current_game.phase='night_actions';
    assert.deepEqual(nextStep(input),{kind:'automatic',reason:'handoff',menu:[pass]});
    const available={...skill,candidates:[0,1]};
    input.pair.self.actions=[available,poison,pass];
    assert.deepEqual(nextStep(input).menu,[available,pass]);
    input.pair.self.actions=[skill];
    assert.equal(nextStep(input).kind,'idle');
    for(const [phase,choices] of [['dream_execution',['reject','accept']],['collaboration',['accept','reject']],
        ['death_skill',['clockwise','counterclockwise','reject']],['before_exile',['accept','reject']]]){
        input.pair.room.current_game.phase=phase;
        input.pair.self.actions=[{...decision('4'),choices,min_targets:0,max_targets:0,candidates:[]}];
        assert.equal(nextStep(input).kind,'request',phase);
    }
});

test('recovery comes first even when the original window expired and the model cannot run',()=>{
    const input=seat([{action:'pass'}]);
    const batch=automaticBatch('7',{action:'vote',candidates:[null]},{target:null},'limit','abstain');
    input.state.attempts=10;
    input.state.expired=input.disabled=input.wrongVersion=true;
    input.restored={batch};
    const step=nextStep(input);
    assert.equal(step.kind,'resume');
    assert.equal(step.restored.batch,batch);
    assert.equal(input.state.attempts,10);
    assert.equal(nextStep({...input,restored:undefined}).kind,'stop');
});

test('only an authorized dispatch spends a slot and the request and failure caps are independent',async()=>{
    const input=seat([chat('1'),decision('2')]);
    const {state,memory}=input;
    assert.deepEqual(nextStep({...input,remainingMs:30000}),{kind:'wait',phase:'loading_notes',delay:10000});
    assert.equal(nextStep(input).kind,'request');
    assert.equal(nextStep({...input,remainingMs:10000}).kind,'stop');
    await memory.notebook.load(null,'7','10');
    state.attempts=9;
    input.remainingMs=30000;
    const step=nextStep(input);
    assert.equal(step.kind,'request');
    assert.deepEqual(step.menu,[decision('2')]);
    assert.equal(state.attempts,9);
    state.attempts=10;
    assert.equal(nextStep(input).reason,'requests');
    state.attempts=3;
    state.history.base=3;
    assert.equal(nextStep(input).reason,'failures');
});

function mockWorker(t,storage) {
    const values=new Map();
    let worker;
    const replace=(key,value)=>{
        const original=Object.getOwnPropertyDescriptor(globalThis,key);
        Object.defineProperty(globalThis,key,{configurable:true,value});
        t.after(()=>original ? Object.defineProperty(globalThis,key,original) : delete globalThis[key]);
    };
    replace('sessionStorage',{
        getItem:key=>values.get(key) ?? null,
        setItem(key,value) { if (!storage) throw new Error('disabled'); values.set(key,value); },
    });
    replace('Worker',class {
        constructor() { worker=this; }
        postMessage() {}
        terminate() {}
    });
    return {currentWorker:()=>worker,values};
}

test('a discarded ballot leaves old note receipts readable without calling them the last batch',async t=>{
    const {currentWorker}=mockWorker(t,true);
    const {pair,session,state,memory}=seat([{action:'vote',candidates:[3,4,null]}]);
    pair.room.current_game.phase='exile_vote';
    session.deadline=performance.now()+60000;
    session.client={};
    state.attempts=1;
    state.followUpReserved=true;
    const note={batchId:'old',index:0,tool:'append_note',state:'note_pending'};
    memory.feedback={window:'8',steps:[note]};
    const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    const pending=requestDecision(runner,{config:{provider:'deepseek',model:'mock',apiKey:'offline',reasoningEffort:'off'},
        menu:[...pair.self.actions],permit:state.budget(),passive:false,count:()=>{}});
    const worker=currentWorker();
    worker.onmessage({data:{ready:true}});
    worker.onmessage({data:{dispatched:true,sentAt:performance.timeOrigin+performance.now()}});
    session.pair={...pair,self:{...pair.self,actions:[{action:'vote',candidates:[4,null]}]}};
    worker.onmessage({data:{ok:true,calls:[ballotCall]}});
    const reply=await pending;
    assert.match(JSON.parse(reply.entry.input).task,/上一批只操作了笔记/);
    assert.equal(reply.batch,undefined);
    const saved=readCheckpoint(memory.key);
    assert.equal(restoreWindow('8',saved,[]).budget().purpose,'replacement');
    const restored=restoreMemory(memory.key,saved,readFeedback(memory.key));
    const completed={...note,state:'success'};
    const late=noteFeedback(restored.feedback,'8','old',[completed]);
    const view=feedback=>JSON.parse(observation({pair:session.pair,actions:session.pair.self.actions,rows:[],gap:false,
        remaining:40000,recall:'',feedback,firstRequest:false}));
    for(const feedback of [memory.feedback,restored.feedback,late]){
        const next=view(feedback);
        assert.deepEqual(next.feedback,{window:'8',steps:feedback.steps});
        assert.doesNotMatch(next.task,/上一批只操作了笔记|建议在/);
        assert.match(next.task,/立即调用 vote/);
    }
    const fresh=mergeFeedback(late,{window:'8',steps:[{...completed,batchId:'new'}]});
    assert.match(view(fresh).task,/笔记操作已完成.*上一批只操作了笔记/);
});

for (const storage of [true,false]) test('a paid reply is owned before replay with '+(storage?'available':'disabled')+' storage',async t=>{
    const {currentWorker,values}=mockWorker(t,storage);
    const {pair,session,state,memory}=seat([{action:'vote',candidates:[3,null]}]);
    pair.room.version='17';
    pair.room.current_game.phase='vote';
    session.deadline=performance.now()+30000;
    session.client={async history(){return [];}};
    const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    let calls=0;
    const pending=requestDecision(runner,{config:{provider:'deepseek',model:'mock',apiKey:'offline',reasoningEffort:'off'},
        menu:[...pair.self.actions],permit:state.budget(),passive:false,count:n=>{calls+=n;}});
    await tick();
    const worker=currentWorker();
    worker.onmessage({data:{ready:true}});
    worker.onmessage({data:{dispatched:true,sentAt:performance.timeOrigin+performance.now()}});
    session.historyPending=true;
    worker.onmessage({data:{ok:true,calls:[ballotCall]}});
    // The first continuation after the Worker result must claim the batch, even before replay can finish.
    await Promise.resolve();
    assert.equal(runner.executing,true);
    const saved=state.pendingBatch;
    assert.equal(saved.phase,'ready');
    assert.equal(saved.evidence.version,'17');
    assert.equal(saved.decisionKey[1],saved.remaining[0].batchId);
    if (storage) assert.deepEqual(readCheckpoint(memory.key).pendingBatch.decisionKey,saved.decisionKey);
    else assert.equal(values.size,0);
    session.online=false;
    runner.notify();
    // The model finished in time. Recovery may still submit inside the final ten seconds.
    session.online=true;
    session.deadline=performance.now()+7000;
    session.historyPending=false;
    runner.notify();
    const reply=await pending;
    assert.equal(reply.batch,saved);
    assert.equal(reply.batch.transportIssue,'disconnected');
    assert.equal(reply.replaced,false);
    const votes=[];
    session.queue={receiptFor(){},submitTracked(action,args){
        votes.push([action.action,args.target]);
        return {finished:Promise.resolve(true),receipt:()=>({state:'accepted',sequence:'1'})};
    }};
    const {steps}=await runner.execute(reply.batch,undefined,reply.replaced);
    assert.deepEqual(votes,[['vote',3]]);
    assert.equal(steps[0].state,'success');
    assert.equal(calls,1);
    assert.equal(state.attempts,1);
    assert.equal(state.failures,0);
});

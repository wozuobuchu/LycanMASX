import assert from 'node:assert/strict';
import {setImmediate as tick} from 'node:timers/promises';
import test from 'node:test';
import {startBatch} from '../../src/ai/batch.ts';
import {actionMenu} from '../../src/ai/action-menu.ts';
import {roundOutcome} from '../../src/ai/decision-feedback.ts';
import {ownsSavedWrite} from '../../src/ai/decision-recovery.ts';
import {requestDecision} from '../../src/ai/seat/decision.ts';
import {DecisionRunner} from '../../src/ai/decision-runner.ts';
import { GameMemory } from '../../src/ai/game-memory.ts';
import { WindowState } from '../../src/ai/seat-state.ts';
import {ActionQueue} from '../../src/protocol/actions.ts';
import {GameError} from '../../src/protocol/messages.ts';
import {decision,player} from './fixtures.mjs';

async function pendingVote(t,phase) {
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    t.mock.method(performance,'now',()=>Date.now());
    const vote={action:'vote',candidates:[3,null]}, pair=player([vote]);
    Object.assign(pair.room,{room_id:'6',version:'1'});
    pair.room.current_game.phase='exile_vote';
    pair.self.current_game.last_sequence=null;
    const writes=[], wire=Promise.withResolvers();
    const client={endpoint:'ws://local',credentials:{user_id:pair.self.user_id,recordingKey:'quiet-'+phase},
        feed:{pair,deadline:1600},settings:{timeout:6000,retries:1},
        async request(_,{data}){
            writes.push(data);
            if (data.window_id==='9') return {ok:true};
            if (['unconfirmed','replaying'].includes(phase) && writes.length===1) throw new GameError('timeout');
            return wire.promise;
        },
        async refreshPair(){
            if (phase==='unconfirmed') pair.self.current_game.last_sequence='0';
            return pair;
        }};
    const session={online:true,client,pair,deadline:client.feed.deadline,history:[]};
    const state=new WindowState('8'), runner=new DecisionRunner(session,new GameMemory(''),state,pair,[],()=>true,()=>{});
    const makeQueue=previous=>new ActionQueue(session.client,()=>runner.notify(),()=>[],true,()=>session.online,previous);
    session.queue=makeQueue();
    t.after(()=>{runner.cancel();session.queue.suspend();wire.resolve({ok:true});});
    const call={id:'vote',index:0,batchId:'quiet',tool:'vote',args:{target:3}};
    const work=runner.execute(startBatch('8',[call],[vote]),undefined,false);
    await tick();
    assert.equal(session.queue.hasPending,true);
    return {vote,pair,writes,wire,client,session,state,runner,makeQueue,work};
}

for (const phase of ['sending','unconfirmed','replaying','syncing'])
test('hosted delivery releases a quiet seat at the calibrated deadline while '+phase,async t=>{
    const {vote,pair,writes,wire,client,session,state,runner,work}=await pendingVote(t,phase);
    const {queue}=session;
    assert.equal(writes.length,phase==='replaying'?2:1);
    if (phase==='syncing') {
        session.historyPending=true;
        runner.notify();
    }
    session.deadline=client.feed.deadline=1300;
    queue.releaseExpired(pair);
    t.mock.timers.tick(299);
    assert.equal(queue.hasPending,true);
    t.mock.timers.tick(1);
    await tick();
    assert.equal(queue.hasPending,false);
    assert.equal(state.pendingBatch,undefined);
    const {steps,corrections}=await work;
    assert.deepEqual(steps.map(s=>[s.state,s.sequence]),[['unconfirmed','0']]);
    assert.equal(queue.communicationIssue,undefined);
    session.historyPending=false;
    pair.room.window_id=pair.room.current_game.window_id='9';
    session.deadline=client.feed.deadline=3000;
    assert.ok(await queue.submitTracked(vote,{target:null},{batchId:'next',index:0}).finished);
    assert.deepEqual(writes.map(w=>w.sequence),phase==='replaying'?['0','0','1']:['0','1']);
    if (phase!=='unconfirmed') {
        wire.resolve({ok:true});
        assert.deepEqual(await corrections[0].receipt,{state:'accepted'});
        assert.equal(queue.receiptFor({batchId:'next',index:0}).state,'accepted');
    }
});

test('hosted delivery uses only the restored clock after a disconnect and another partial snapshot',async t=>{
    const {pair,writes,client,session,state,runner,makeQueue,work}=await pendingVote(t,'reconnecting');
    const first=session.queue;
    Object.assign(session,{online:false,pair:null,deadline:null});
    first.suspend();
    runner.notify();
    await tick();
    t.mock.timers.tick(700);
    Object.assign(session,{online:true,pair,deadline:2000,historyPending:true,client:{...client,feed:{pair,deadline:2000}}});
    const restored=session.queue=makeQueue(first);
    runner.notify();
    await tick();
    assert.equal(state.pendingBatch?.phase,'wire');
    assert.equal(writes.length,1);
    session.historyPending=false;
    restored.restore(pair,false,write=>ownsSavedWrite(state.pendingBatch,write));
    runner.notify();
    await tick();
    assert.deepEqual(writes,[writes[0],writes[0]]);
    session.historyPending=true;
    runner.notify();
    t.mock.timers.tick(299);
    assert.equal(restored.hasPending,true);
    t.mock.timers.tick(1);
    await tick();
    assert.equal(restored.hasPending,false);
    assert.equal(state.pendingBatch,undefined);
    const {steps}=await work;
    assert.deepEqual(steps.map(s=>[s.state,s.sequence,s.protocolCheck.replays]),[['unconfirmed','0',1]]);
});

for (const {echoed,ended} of [{echoed:false},{echoed:true},{echoed:true,ended:true}])
test('reconnecting '+(ended?'after settlement':'in the next window')+' waits for history before recording a lost '+
    (echoed?'speech echo':'speech request'),async t=>{
    const action={action:'game_chat',channel:'game'}, pair=player([action]);
    pair.room.room_id='6';pair.room.public_seq='0';pair.self.current_game.last_sequence=null;
    pair.self.chat.game='write';
    const sent=Promise.withResolvers(), deadline=performance.now()+20000;
    const client={endpoint:'offline',credentials:{user_id:pair.self.user_id,recordingKey:'lost-speech-'+echoed+'-'+ended},
        feed:{pair,deadline},request(){sent.resolve();return new Promise(()=>{});}};
    const session={online:true,client,pair,history:[],deadline};
    const queue=session.queue=new ActionQueue(client,()=>{},()=>session.history,true,()=>session.online);
    const state=new WindowState('8'), runner=new DecisionRunner(session,new GameMemory(''),state,pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    const call={id:'a',index:0,batchId:'speech',tool:'speak',args:{text:'hello'}};
    const result=runner.execute(startBatch('8',[call],[action]),undefined,false);
    await sent.promise;
    Object.assign(session,{online:false,pair:null,deadline:null});
    queue.suspend();runner.notify();
    await tick();

    const next=structuredClone(pair);
    if (echoed) next.self.current_game.last_sequence='0';
    if (ended) {
        next.room.running=false;
        next.self.last_result=next.self.current_game;
        next.room.current_game=next.self.current_game=null;
    } else next.room.window_id=next.room.current_game.window_id='9';
    const restored={...client,feed:{pair:next,deadline},request(){assert.fail('old speech must not be replayed');}};
    Object.assign(session,{online:true,client:restored,pair:next,deadline,historyPending:true});
    session.queue=new ActionQueue(restored,()=>{},()=>session.history,true,()=>session.online,queue);
    runner.notify();
    await tick();
    assert.equal(state.pendingBatch?.phase,'wire');
    if (echoed) session.history.push({stream:'public',event:{event:'chat',seq:'1',sender:pair.self.user_id,
        window_id:'8',channel:'game',text:call.args.text}});
    session.historyPending=false;
    session.queue.restore(next,false,write=>ownsSavedWrite(state.pendingBatch,write));
    runner.notify();
    const {steps}=await result;
    assert.deepEqual(steps.map(s=>[s.tool,s.state,s.sequence]),[['speak',echoed?'success':'expired','0']]);
});

test('an accepted interrupt still fences its handoff when reconnecting before the paired board',async t=>{
    const actions=[{action:'use_skill',skill_instance_id:'1',skill:'self_destruct'},{action:'end_speech'}];
    const pair=player(actions), writes=[], deadline=performance.now()+20000;
    Object.assign(pair.room.current_game,{phase:'day_speech',day:2,speaker:pair.self.current_game.seat});
    pair.self.current_game.last_sequence=null;
    const queue={receiptFor(){},submitTracked(action){
        const sequence=String(writes.length);
        writes.push(action.action);
        return {finished:Promise.resolve(true),receipt:()=>({state:'accepted',sequence})};
    }};
    const session={online:true,pair,client:{},queue,deadline};
    const runner=new DecisionRunner(session,new GameMemory(''),new WindowState('8'),pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    const calls=['use_skill_1','end_speak'].map((tool,index)=>({id:String(index),index,batchId:'interrupt',tool,args:{}}));
    const result=runner.execute(startBatch('8',calls,actions),undefined,false);
    await tick();
    Object.assign(session,{online:false,pair:null,deadline:null});
    runner.notify();
    await tick();
    Object.assign(session,{online:true,pair,deadline});
    runner.notify();
    await tick();
    assert.deepEqual(writes,['use_skill']);
    pair.self.current_game.last_sequence='0';
    runner.notify();
    assert.deepEqual((await result).steps.map(s=>s.state),['success','success']);
    assert.deepEqual(writes,['use_skill','end_speech']);
});

for (const reconnectFirst of [true,false])
test('a paid batch keeps independent valid choices when the '+(reconnectFirst?'hand':'reply')+' arrives first',async t=>{
    const original=Object.getOwnPropertyDescriptor(globalThis,'Worker');
    let worker;
    class ModelWorker {
        constructor(){worker=this;}
        postMessage(){}
        terminate(){}
    }
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:ModelWorker});
    t.after(()=>{
        if (original) Object.defineProperty(globalThis,'Worker',original);
        else delete globalThis.Worker;
    });
    async function run(pair,live,calls) {
        const state=new WindowState('8'), deadline=performance.now()+20000;
        const sent=[], queue={receiptFor(){},submitTracked(action){
            const sequence=String(sent.length);
            sent.push(action.decision_id ?? action.action);
            return {finished:Promise.resolve(true),receipt:()=>({state:'accepted',sequence})};
        }};
        const session={online:true,pair,history:[],client:{async history(){return [];}},deadline,queue};
        const runner=new DecisionRunner(session,new GameMemory(''),state,pair,[],()=>true,()=>{});
        t.after(()=>runner.cancel());
        const result=requestDecision(runner,{config:{provider:'deepseek',model:'mock',apiKey:'offline',reasoningEffort:'off'},
            menu:[...pair.self.actions],permit:state.budget(),passive:false,count:()=>{}});
        await tick();
        worker.onmessage({data:{ready:true}});
        worker.onmessage({data:{dispatched:true,sentAt:performance.timeOrigin+performance.now()}});
        Object.assign(session,{online:false,pair:null,deadline:null});
        runner.notify();
        const reconnect=()=>{
            Object.assign(session,{online:true,pair:live,deadline:deadline+10000});
            runner.notify();
        };
        if (reconnectFirst) {
            reconnect();
            assert.equal(runner.deadline(),deadline);
        }
        worker.onmessage({data:{ok:true,calls}});
        const reply=await result;
        const execution=runner.execute(reply.batch,undefined,reply.replaced);
        if (!reconnectFirst) {
            await tick();
            assert.deepEqual(sent,[]);
            reconnect();
        }
        const {steps}=await execution;
        assert.ok(steps.every(s=>s.state!=='expired' || s.transportIssue==='disconnected'));
        assert.equal(state.attempts,1);
        return {steps,state,sent,menu:actionMenu(session.pair,session,runner.memory,state)};
    }
    for (const {ids,live,states,writes,remaining,replacement} of [
        {ids:['1'],live:[{...decision('1'),candidates:[3,4]}],states:['success'],writes:['1'],remaining:[]},
        {ids:['1'],live:[{...decision('1'),candidates:[4]}],states:['expired'],writes:[],remaining:['1'],replacement:true},
        {ids:['1','2'],live:[decision('2')],states:['expired','success'],writes:['2'],remaining:[]},
        {ids:['1','2'],live:[{...decision('1'),candidates:[4]},decision('2')],
            states:['expired','success'],writes:['2'],remaining:['1'],replacement:true},
    ]) {
        const calls=ids.map((id,index)=>({id,index,tool:'reply_'+id,args:{choice:'accept',targets:[3]}}));
        const {steps,state,sent,menu}=await run(player(ids.map(decision)),player(live),calls);
        assert.deepEqual(steps.map(s=>s.state),states);
        assert.deepEqual(sent,writes);
        assert.deepEqual(menu.map(a=>a.decision_id),remaining);
        assert.equal(state.replacement,!!replacement);
    }
    function night(skill,candidates,window='8') {
        const p=player([{action:'use_skill',skill_instance_id:skill,skill:'wolf_attack',min_targets:1,max_targets:1,candidates},
            {action:'pass'}]);
        p.room.window_id=window;
        Object.assign(p.room.current_game,{window_id:window,phase:'night_actions',night_step:'wolves'});
        return p;
    }
    const calls=[{id:'a',index:0,tool:'use_skill_1',args:{targets:[3]}},{id:'b',index:1,tool:'pass',args:{}}];
    for (const live of [night('1',[4]),night('2',[4]),night('1',[4],'9')]) {
        const {steps,state,sent,menu}=await run(night('1',[3,4]),live,calls);
        const same=live.room.window_id==='8';
        assert.deepEqual(sent,[]);
        assert.deepEqual(steps.map(s=>s.state),['expired',same?'skipped':'expired']);
        assert.equal(roundOutcome(steps),'incomplete');
        assert.equal(state.replacement,same);
        if (same) {
            assert.equal(state.budget(false).purpose,'replacement');
            assert.deepEqual(menu.find(a=>a.action==='use_skill').candidates,[4]);
        }
    }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {setImmediate as tick} from 'node:timers/promises';
import {ownsSavedWrite,readCheckpoint,recoverProgress,restoreMemory,restoreWindow,seatKey} from '../../src/ai/decision-recovery.ts';
import {DecisionRunner} from '../../src/ai/decision-runner.ts';
import {automaticBatch} from '../../src/ai/execution/handoff.ts';
import {mergeFeedback,roundOutcome} from '../../src/ai/decision-feedback.ts';
import {ActionQueue} from '../../src/protocol/actions.ts';
import {GameError} from '../../src/protocol/messages.ts';
import {editNotebook} from '../../src/storage/notebook.ts';
import {decision,player} from './fixtures.mjs';

// Captured from 7d2c9a3. Keep these independent of the current serializers and tool ordering.
const key='["ws://local","legacy","22","6","7","10"]';
const pending='["lycan:pending","ws://local","legacy","22"]';
const vote={id:'a',index:0,tool:'vote',batchId:'prior',args:{target:3}};
const note={id:'b',index:1,tool:'append_note',batchId:'prior',args:{text:'vote for 3'}};
const ready={
    window:'8',offered:[{action:'vote',candidates:[3,null]},{action:'append_note'}],evidence:{version:'17',lateReply:false},
    phase:'ready',completed:[],remaining:[note,vote],decisionKey:[1798236000000,'prior'],
};
const wire={...ready,phase:'wire',priorFailures:1,remaining:[vote],
    completed:[{...note,state:'success',detail:'笔记已保存',value:{id:1}}]};
const closed={
    id:'483df9ca6caad54f6ad63536004b9e83',key:'vote',action:{action:'vote',candidates:[3,null]},args:{target:3},
    room:'6',game:'7',window:'8',running:true,stream:'10',before:'4',attempts:0,step:{batchId:'prior',index:0},
    sequence:'5',sentVersion:'17',result:'accepted',closed:true,
};

function storage(t,pendingBatch,receipt) {
    const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    const data=new Map();
    data.set('lycan:host:requests:'+key,JSON.stringify({
        language:'zh-Hans',direction:'clockwise',window:'8',count:4,failures:1,signupConfirmed:false,pendingNotes:[],
        expiredWindow:false,finishAfterNotes:false,continuation:false,replacement:false,recallLog:{calls:[]},pendingBatch,
    }));
    if (receipt) {
        data.set(pending,JSON.stringify(receipt));
        data.set('lycan:sequence:'+pending,JSON.stringify(['["6","7","10"]','5']));
    }
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
        getItem:k=>data.get(k)??null,setItem:(k,v)=>data.set(k,v),removeItem:k=>data.delete(k),
    }});
    t.after(()=>{
        if (previous) Object.defineProperty(globalThis,'sessionStorage',previous);
        else delete globalThis.sessionStorage;
    });
}

for (const {name,batch,receipt,result} of [
    {name:'a paid reply waiting for replay',batch:ready,result:'success'},
    {name:'a wire step with no queue record',batch:wire,result:'unconfirmed'},
    {name:'a closed receipt awaiting consumption',batch:wire,receipt:closed,result:'success'},
]) test('7d2c9a3 restores '+name,async t=>{
    storage(t,batch,receipt);
    const pair=player([{action:'vote',candidates:[3,null]}]);
    Object.assign(pair.room,{room_id:'6',version:'17'});
    pair.room.current_game.phase='vote';
    pair.self.current_game.last_sequence='4';
    const saved=readCheckpoint(key), memory=restoreMemory(key,saved);
    const state=restoreWindow('8',saved,memory.notebook.pending);
    const sent=[], edits=[];
    // A previous writer may have committed the note before publishing its checkpoint.
    let book={lastId:1,notes:[{id:1,text:'vote for 3'}],receipts:{8:[{batchId:'prior',index:1,noteId:1}]}};
    const client={endpoint:'ws://local',credentials:{user_id:'22',recordingKey:'legacy'},feed:{pair},settings:{retries:0},
        async request(op,{data}) { sent.push([op,data]); },
        recordings:{async writeNote(game,stream,window,step,edit) {
            edits.push([game,stream,window,step]);
            return book=editNotebook(book,window,step,edit);
        }}};
    const queue=new ActionQueue(client,()=>{},()=>[],true,()=>true);
    queue.restore(pair,true,write=>ownsSavedWrite(state.pendingBatch,write));
    const restored=recoverProgress(state,queue.takeRestoredWrite(pair),memory.text);
    assert.equal(queue.takeRestoredWrite(pair),undefined);
    assert.deepEqual(restored.batch.decisionKey,[1798236000000,'prior']);
    const session={client,queue,pair,online:true,historyPending:batch===ready,history:[],deadline:performance.now()+20000};
    const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    const execution=runner.execute(restored.batch,restored,false);
    if (session.historyPending) {
        await tick();
        assert.deepEqual(sent,[]);
        session.historyPending=false;
        runner.notify();
    }
    const outcome=await execution;
    const steps=await outcome.pending?.work ?? outcome.steps;
    assert.deepEqual(steps.map(s=>[s.batchId,s.id,s.index,s.tool,s.state]),[
        ['prior','b',1,'append_note','success'],['prior','a',0,'vote',result],
    ]);
    assert.deepEqual(steps[0].value,{id:1});
    assert.deepEqual(book.notes,[{id:1,text:'vote for 3'}]);
    assert.deepEqual(edits,batch===ready ? [['7','10','8',{batchId:'prior',index:1}]] : []);
    assert.deepEqual(sent,batch===ready ? [['game_request',{target:3,action:'vote',game_id:'7',window_id:'8',sequence:'5'}]] : []);
    if (receipt) assert.equal(steps[1].commandId,closed.id);
    assert.equal(steps[1].sequence,result==='success'?'5':undefined);
    assert.equal(state.attempts,4);
    assert.equal(state.failures,1);
    assert.equal(state.pendingBatch,undefined);
});

for (const phase of ['ready','wire']) test('cancelling a '+phase+' runner leaves the original vote for its successor',async t=>{
    storage(t,{...ready,remaining:[vote]});
    const pair=player([closed.action]);
    Object.assign(pair.room,{room_id:'6',version:'17'});
    pair.room.current_game.phase='vote';
    pair.self.current_game.last_sequence='4';
    const saved=readCheckpoint(key), state=restoreWindow('8',saved,[]);
    const sent=[], client={endpoint:'ws://local',credentials:{user_id:'22',recordingKey:'legacy'},feed:{pair},settings:{retries:0},
        request(_op,{data}) { sent.push(data); return new Promise(()=>{}); }};
    function session() {
        return {client,endpoint:client.endpoint,online:true,pair,history:[],deadline:performance.now()+20000,
            queue:new ActionQueue(client,()=>{},()=>[],true,()=>true)};
    }
    const first=session();
    first.historyPending=phase==='ready';
    const runner=new DecisionRunner(first,restoreMemory(key,saved),state,pair,[],()=>true,()=>{});
    const execution=runner.execute(state.pendingBatch,recoverProgress(state),false);
    await tick();
    assert.equal(readCheckpoint(key).pendingBatch.phase,phase);
    runner.cancel();
    first.queue.suspend();
    assert.equal(await execution,undefined);

    const next=session(), checkpoint=readCheckpoint(key), resumed=restoreWindow('8',checkpoint,[]);
    assert.equal(resumed.pendingBatch.phase,phase);
    assert.deepEqual(resumed.pendingBatch.remaining,[vote]);
    client.request=async (_op,{data})=>{ sent.push(data); return {ok:true}; };
    next.queue.restore(pair,true,write=>ownsSavedWrite(resumed.pendingBatch,write));
    await tick();
    const restored=recoverProgress(resumed,next.queue.takeRestoredWrite(pair));
    const successor=new DecisionRunner(next,restoreMemory(key,checkpoint),resumed,pair,[],()=>true,()=>{});
    const {steps}=await successor.execute(restored.batch,restored,false);
    assert.deepEqual(steps.map(s=>[s.tool,s.state,s.sequence]),[['vote','success','5']]);
    assert.deepEqual(sent.map(data=>data.sequence),phase==='wire'?['5','5']:['5']);
    assert.equal(resumed.attempts,4);
});

test('a rehost cannot reuse a completed chat sequence when the board and queue storage lag behind',async t=>{
    const speak={action:'game_chat',channel:'game'}, end={action:'end_speech'};
    const batch={...ready,offered:[speak,end],
        completed:[{...vote,tool:'speak',args:{text:'hello'},state:'success',sequence:'5'}],
        remaining:[{...note,tool:'end_speak',args:{}}]};
    storage(t,batch);
    const pair=player([speak,end]);
    Object.assign(pair.room,{room_id:'6',version:'17',public_seq:'9'});
    Object.assign(pair.room.current_game,{phase:'day_speech',speaker:2});
    pair.self.chat.game='write';
    pair.self.current_game.last_sequence='4';
    const state=restoreWindow('8',readCheckpoint(key),[]);
    const sent=[], client={endpoint:'ws://local',credentials:{user_id:'22',recordingKey:'legacy'},feed:{pair},settings:{retries:0},
        async request(_op,{data}) { sent.push(data); return {ok:true}; }};
    const queue=new ActionQueue(client,()=>{},()=>[],true,()=>true);
    queue.restore(pair,true,write=>ownsSavedWrite(state.pendingBatch,write));
    const restored=recoverProgress(state,queue.takeRestoredWrite(pair));
    const session={client,queue,pair,online:true,history:[],deadline:performance.now()+20000};
    const runner=new DecisionRunner(session,restoreMemory(key),state,pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    const {steps}=await runner.execute(restored.batch,restored,false);
    assert.deepEqual(sent.map(data=>[data.action,data.sequence]),[['end_speech','6']]);
    assert.deepEqual(steps.map(s=>s.sequence),['5','6']);
});

test('a completed targetless skill keeps the same permissions after rehosting as after a live receipt',async t=>{
    const skill={action:'use_skill',skill:'self_destruct',skill_instance_id:'1',candidates:[],min_targets:0,max_targets:0};
    const call={...vote,tool:'use_skill_1',args:{}};
    const batch={...ready,offered:[skill],completed:[{...call,state:'success',sequence:'5'}],
        remaining:[{...call,id:'b',index:1}]};
    const pair=player([skill]);
    Object.assign(pair.room.current_game,{phase:'day_speech',speaker:3});
    pair.self.current_game.last_sequence='5';
    const state=restoreWindow('8',{window:'8',count:1,pendingBatch:batch},[]);
    const sent=[], queue={observeSequence(){},submitTracked(action,args){
        sent.push([action,args]);
        return {finished:Promise.resolve(true),receipt:()=>({state:'accepted'})};
    }};
    const session={client:{},queue,pair,online:true,history:[],deadline:performance.now()+20000};
    const runner=new DecisionRunner(session,restoreMemory(''),state,pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    const restored=recoverProgress(state);
    const {steps}=await runner.execute(restored.batch,restored,false);
    assert.deepEqual(sent,[]);
    assert.deepEqual(steps.map(s=>s.state),['success','failed']);
    assert.deepEqual(steps[0].args,{});
});

test('a rehost checks the original offer and the live hand without inventing a disconnect',async t=>{
    const skill={action:'use_skill',skill:'wolf_attack',skill_instance_id:'1',candidates:[3,4],min_targets:1,max_targets:1};
    const pass={action:'pass'};
    const attack={...vote,tool:'use_skill_1',args:{targets:[3]}};
    const finish={...note,tool:'pass',args:{}};
    async function replay(offered,remaining,live,window='8'){
        const pair=player(live);
        pair.room.window_id=pair.room.current_game.window_id=window;
        const saved={window:'8',count:4,failures:2,pendingBatch:{...ready,offered,remaining}};
        const state=restoreWindow(window,structuredClone(saved),[]);
        const memory=restoreMemory('',saved);
        const sent=[];
        const queue={receiptFor(){},submitTracked(action,args,step){
            sent.push([action.action,action.decision_id,args,step]);
            return {finished:Promise.resolve(true),receipt:()=>({state:'accepted',sequence:'5'})};
        }};
        const session={client:{},queue,pair,online:true,history:[],deadline:performance.now()+20000};
        const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
        t.after(()=>runner.cancel());
        const restored=recoverProgress(state);
        const {steps}=await runner.execute(restored.batch,restored,false);
        assert.equal(mergeFeedback(undefined,{window:'8',steps}).transportIssues,undefined);
        return {states:steps.map(s=>s.state),outcome:roundOutcome(steps),replacement:state.replacement,sent};
    }
    for(const changed of [{...skill,candidates:[4]},{...skill,skill_instance_id:'2'}]){
        assert.deepEqual(await replay([skill,pass],[attack,finish],[changed,pass]),{
            states:['expired','skipped'],outcome:'incomplete',replacement:true,sent:[],
        });
        assert.deepEqual(await replay([skill,pass],[attack,finish],[changed,pass],'9'),{
            states:['expired','expired'],outcome:'incomplete',replacement:false,sent:[],
        });
    }
    for(const invalid of [{...attack,args:{targets:[5]}},{...attack,invalid:true,error:'invalid original choice'}]){
        assert.deepEqual(await replay([skill,pass],[invalid,finish],[{...skill,candidates:[5]},pass]),{
            states:['failed','skipped'],outcome:'failed',replacement:false,sent:[],
        });
    }
    const args={choice:'accept',targets:[3]};
    const replies=[{...vote,tool:'reply_1',args},{...note,tool:'reply_2',args}];
    assert.deepEqual(await replay([decision('1'),decision('2')],replies,[decision('2')]),{
        states:['expired','success'],outcome:'incomplete',replacement:false,
        sent:[['decision','2',args,{batchId:'prior',index:1}]],
    });
});

for(const rehost of [false,true]) test('a '+(rehost?'restored':'live')+' pass cannot surrender a skill reopened after acceptance',async t=>{
    for(const change of ['target','helper','unspent','none']){
        const helper=change==='helper';
        const skill={action:'use_skill',skill_instance_id:'1',skill:helper?'cooperative_poison':'inspect_alignment',
            min_targets:1,max_targets:1,candidates:[3,4,5],...helper && {helpers:[4,5],helper_count:1}};
        const other={...skill,skill_instance_id:'2'}, pass={action:'pass'};
        const use={...vote,tool:'use_skill_1',args:{targets:[3],...helper && {helpers:[4]}}};
        const finish={...note,tool:'pass',args:{}};
        const offered=[skill,other,pass];
        const live=change==='target' ? [{...skill,candidates:[4,5]},pass] :
            helper ? [{...skill,candidates:[3,5],helpers:[5]},pass] : change==='unspent' ? offered : [];
        const pair=player(rehost?live:offered);
        pair.room.current_game.phase='night_actions';
        const batch={...ready,offered,completed:rehost?[{...use,state:'success',sequence:'5'}]:[],
            remaining:rehost?[finish]:[use,finish]};
        const state=restoreWindow('8',{window:'8',count:1,pendingBatch:batch},[]);
        const sent=[], queue={observeSequence(){},submitTracked(action){
            sent.push(action.action);
            pair.self.actions=live;
            return {finished:Promise.resolve(true),receipt:()=>({state:'accepted',sequence:'5'})};
        }};
        const session={client:{},queue,pair,online:true,history:[],deadline:performance.now()+20000};
        const runner=new DecisionRunner(session,restoreMemory(''),state,pair,[],()=>true,()=>{});
        t.after(()=>runner.cancel());
        const {steps}=await runner.execute(batch,rehost?recoverProgress(state):undefined,false);
        const reopened=change==='target' || helper;
        const expected=rehost?[]:['use_skill'];
        if(change==='unspent')expected.push('pass');
        assert.deepEqual(sent,expected,change);
        assert.deepEqual(steps.map(s=>s.state),['success',reopened?'expired':'success'],change);
        assert.equal(steps[0].sequence,'5');
        assert.equal(state.replacement,reopened,change);
        assert.equal(roundOutcome(steps),reopened?'incomplete':'success');
    }
});

test('a pass uses the latest accepted target when the board lags behind a reopened skill',async t=>{
    const first={action:'use_skill',skill_instance_id:'1',skill:'inspect_alignment',min_targets:1,max_targets:1,candidates:[3,4,5]};
    const other={...first,skill_instance_id:'2'}, pass={action:'pass'};
    const batch={...ready,offered:[first,other,pass],
        completed:[{...vote,tool:'use_skill_1',args:{targets:[3]},state:'success',sequence:'4'}],
        remaining:[{...note,tool:'use_skill_1',args:{targets:[4]}},{...vote,id:'c',index:2,tool:'pass',args:{}}]};
    storage(t,batch);
    const pair=player([{...first,candidates:[4,5]},other,pass]);
    Object.assign(pair.room,{room_id:'6',version:'17'});
    pair.room.current_game.phase='night_actions';
    pair.self.current_game.last_sequence='4';
    const saved=readCheckpoint(key), state=restoreWindow('8',saved,[]);
    const sent=[], client={endpoint:'ws://local',credentials:{user_id:'22',recordingKey:'legacy'},feed:{pair},settings:{retries:0},
        async request(_op,{data}) { sent.push(data); return {ok:true}; }};
    const queue=new ActionQueue(client,()=>{},()=>[],true,()=>true);
    queue.restore(pair,true,write=>ownsSavedWrite(state.pendingBatch,write));
    const restored=recoverProgress(state,queue.takeRestoredWrite(pair));
    const session={client,queue,pair,online:true,history:[],deadline:performance.now()+20000};
    const runner=new DecisionRunner(session,restoreMemory(key,saved),state,pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    const {steps}=await runner.execute(restored.batch,restored,false);
    assert.deepEqual(sent.map(d=>[d.action,d.skill_instance_id,d.targets,d.sequence]),[
        ['use_skill','1',[4],'5'],['pass',undefined,undefined,'6'],
    ]);
    assert.deepEqual(steps.map(s=>[s.state,s.sequence]),[['success','4'],['success','5'],['success','6']]);
    assert.equal(queue.takeReopenedAction(pair),false);
    assert.equal(state.replacement,false);
});

for(const mode of ['busy','rehost','accepted','lagging','new skill','new offer','no targets'])
test('a pass only covers skills remaining in the original offer: '+mode,async t=>{
    const first={action:'use_skill',skill_instance_id:'1',skill:'inspect_alignment',min_targets:1,max_targets:1,candidates:[3,4,5]};
    const other={...first,skill_instance_id:'2'}, pass={action:'pass'};
    const batch={...ready,offered:[other,pass],remaining:[{...vote,tool:'pass',args:{}}]};
    const pair=player([first,other,pass]);
    Object.assign(pair.room,{room_id:'6',version:'17'});
    pair.room.current_game.phase='night_actions';
    pair.self.current_game.last_sequence='4';
    if(mode==='no targets')first.candidates=[];
    if(mode==='new skill' || mode==='new offer')reopen();
    if(mode==='new offer')batch.offered=pair.self.actions;
    storage(t,batch);
    const saved=readCheckpoint(key), state=restoreWindow('8',saved,[]);
    // A previous batch was accepted before its board arrived. Its skill was omitted from this offer.
    state.submittedSkills.set('use_skill/1',{targets:[3]});
    const sent=[], client={endpoint:'ws://local',credentials:{user_id:'22',recordingKey:'legacy'},feed:{pair},settings:{retries:1},
        async request(_op,{data}){
            sent.push(data);
            if(mode==='busy' && sent.length===1) throw new GameError('busy',{ok:false});
            if(mode==='rehost' || mode==='accepted')return new Promise(()=>{});
            return {ok:true};
        },async refreshPair(){return reopen();}};
    function reopen(){
        pair.room.version='18';
        pair.self.current_game.last_sequence=mode==='accepted'?'6':'5';
        pair.self.actions=[{...first,candidates:[4,5]},other,pass];
        if(mode==='accepted')pair.self.current_game.submitted=[{action:'pass',scope:'remaining'}];
        return pair;
    }
    const makeQueue=()=>new ActionQueue(client,()=>{},()=>[],true,()=>true);
    let queue=makeQueue();
    queue.restore(pair,true);
    queue.observeSequence(pair,'5');
    const session={client,queue,pair,online:true,history:[],deadline:performance.now()+20000};
    const runner=new DecisionRunner(session,restoreMemory(key,saved),state,pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    const execution=runner.execute(batch,undefined,false);
    await tick();
    if(mode==='rehost' || mode==='accepted'){
        runner.cancel();
        queue.suspend();
        await execution;
        queue=makeQueue();
        const resumed=restoreWindow('8',readCheckpoint(key),[]);
        queue.restore(reopen(),true,write=>ownsSavedWrite(resumed.pendingBatch,write));
        await tick();
        assert.equal(queue.takeRestoredWrite(pair)?.state,mode==='accepted'?'accepted':'action_invalidated');
    }else if(mode==='new skill'){
        const {steps}=await execution;
        assert.equal(steps[0].state,'expired');
        assert.equal(state.replacement,true);
    }else{
        const {steps}=await execution;
        assert.equal(steps[0].state,mode==='busy'?'unconfirmed':'success');
    }
    assert.equal(queue.hasPending,false);
    assert.equal(queue.takeReopenedAction(pair),mode==='busy' || mode==='rehost');
    assert.deepEqual(sent,mode==='new skill'?[]:[{action:'pass',game_id:'7',window_id:'8',sequence:'6'}]);
});

test('a running wire step cannot take a receipt from another seat, game, window or payload',async t=>{
    for(const mismatch of ['endpoint','identity','user','room','game','stream','window','args','id','sequence','none']){
        const pair=player([closed.action]);
        pair.room.room_id='6';
        const saved={window:'8',count:1,pendingBatch:{...ready,remaining:[vote]}};
        const memory=restoreMemory('',saved), state=restoreWindow('8',saved,[]);
        const restored=recoverProgress(state);
        const finished=Promise.withResolvers();
        const session={endpoint:'ws://local',online:true,pair,history:[],deadline:performance.now()+20000,
            client:{credentials:{recordingKey:'legacy'}},queue:{submitTracked(){
                return {finished:finished.promise,receipt:()=>({id:closed.id,sequence:'5',state:'unknown'})};
            }}};
        assert.equal(seatKey(session,pair),key);
        const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
        t.after(()=>runner.cancel());
        const execution=runner.execute(restored.batch,restored,false);
        assert.equal(state.pendingBatch.phase,'wire');
        session.online=false;
        runner.notify();
        finished.resolve(false);
        await tick();
        const live=session.pair=structuredClone(pair);
        const receipt={...closed,state:'accepted'};
        let checked=0;
        session.client={credentials:{recordingKey:'legacy'}};
        session.queue={reconcileObserved(){checked++;},receiptFor(){return receipt;}};
        if(mismatch==='endpoint') session.endpoint='ws://other';
        if(mismatch==='identity') session.client.credentials.recordingKey='other';
        if(mismatch==='user') live.self.user_id='23';
        if(mismatch==='room') live.room.room_id='16';
        if(mismatch==='game') live.room.game_id='17';
        if(mismatch==='stream') live.self.private_stream_id='20';
        if(mismatch==='window') receipt.window='9';
        if(mismatch==='args') receipt.args={target:null};
        if(mismatch==='id') receipt.id='other';
        if(mismatch==='sequence') receipt.sequence='6';
        session.online=true;
        session.historyPending=!['window','args','id','sequence','none'].includes(mismatch);
        runner.notify();
        const {steps}=await execution;
        assert.equal(checked,session.historyPending ? 0 : 1,mismatch);
        assert.equal(steps[0].state,mismatch==='none'?'success':'unconfirmed',mismatch);
        assert.equal(steps[0].commandId,closed.id,mismatch);
        assert.equal(steps[0].sequence,'5',mismatch);
    }
});

test('rehosting an automatic decline expires a lost invitation and keeps a fresh decline executable',async t=>{
    for(const rehosted of [false,true]){
        const pair=player([decision('2')]);
        const batch=automaticBatch('8',decision(rehosted?'1':'2'),{choice:'reject',targets:[]},'limit','decline');
        const state=restoreWindow('8',JSON.parse(JSON.stringify({window:'8',count:10,pendingBatch:rehosted?batch:undefined})),[]);
        if(!rehosted) state.pendingBatch=batch;
        const sent=[], queue={submitTracked(action,args){
            sent.push([action.decision_id,args]);
            return {finished:Promise.resolve(true),receipt:()=>({state:'accepted',sequence:'5'})};
        }};
        const session={client:{},queue,pair,online:true,history:[],deadline:performance.now()+20000};
        const runner=new DecisionRunner(session,restoreMemory(''),state,pair,[],()=>true,()=>{});
        t.after(()=>runner.cancel());
        const restored=recoverProgress(state);
        const {steps}=await runner.execute(restored.batch,restored,false);
        assert.equal(steps[0].state,rehosted?'expired':'success');
        assert.equal(steps[0].transportIssue,undefined);
        assert.deepEqual(sent,rehosted?[]:[['2',{choice:'reject',targets:[]}]]);
        assert.equal(state.attempts,10);
    }
});

const confirmed={action:closed.action,args:closed.args,commandId:closed.id,sequence:closed.sequence};
for(const fault of ['id','sequence','both','matching pending','matching failure','legacy']) {
    test('a checkpoint confirmation survives a queue record with '+fault,async t=>{
        const batch={...wire,confirmed:fault==='legacy'?{action:closed.action,args:closed.args}:confirmed};
        const receipt={...closed};
        if(fault==='id' || fault==='both') receipt.id='B';
        if(fault==='sequence' || fault==='both') receipt.sequence='6';
        if(fault==='both' || fault==='matching pending'){
            delete receipt.closed;
            delete receipt.result;
        } else if(fault==='matching failure'){
            receipt.result='failed';
            receipt.code='invalid_target';
        }
        storage(t,batch,receipt);
        const pair=player([closed.action]);
        Object.assign(pair.room,{room_id:'6',version:'18'});
        pair.room.current_game.phase='vote';
        pair.self.current_game.last_sequence='4';
        const state=restoreWindow('8',readCheckpoint(key),[]);
        const sent=[];
        const client={endpoint:'ws://local',credentials:{user_id:'22',recordingKey:'legacy'},feed:{pair},settings:{retries:0},
            async request(op,{data}){sent.push(data);}};
        const queue=new ActionQueue(client,()=>{},()=>[],true,()=>true);
        queue.restore(pair,true,write=>ownsSavedWrite(state.pendingBatch,write));
        await tick();
        assert.deepEqual(sent,[]);
        assert.equal(queue.hasPending,false);
        const restored=recoverProgress(state,queue.takeRestoredWrite(pair));
        assert.equal(restored.receipt.state,'success');
        assert.equal(restored.receipt.commandId,closed.id);
        assert.equal(restored.receipt.sequence,'5');
    });
}

import assert from 'node:assert/strict';
import test from 'node:test';
import { languages } from '../../src/i18n/index.ts';
import { promptTranslator as translator } from '../../src/i18n/prompts.ts';
import { recordRecalls } from '../../src/ai/context/recall-log.ts';
import { checkpoint, readCheckpoint, readFeedback, recoverProgress, restoreMemory, restoreWindow, saveCheckpoint, saveFeedback } from '../../src/ai/decision-recovery.ts';
import { DecisionRunner } from '../../src/ai/decision-runner.ts';
import { recall } from '../../src/ai/execution/recall.ts';
import { requestDecision } from '../../src/ai/seat/decision.ts';
import { GameMemory } from '../../src/ai/game-memory.ts';
import { WindowState } from '../../src/ai/seat-state.ts';
import { observation } from '../../src/ai/turn.ts';
import { decisionPrompt } from '../../src/ai/tool-input.ts';
import { player } from './fixtures.mjs';

const vote={action:'vote',candidates:[1,3,null]};
const actions=[vote,{action:'recall'}];
const hit=(seq,text,source='public')=>({source,event:{seq,event:'chat',seat:3,text,period:'day/1'}});
const step=(batchId,entries=[],extra={},index=0)=>({
    tool:'recall',batchId,index,id:String(index),state:'success',args:{query:'3号'},
    value:{query:'3号',page:1,gap:false,entries,...extra},
});
function prompt(log,extra={}) {
    const pair=player([vote]);
    pair.room.current_game.phase='exile_vote';
    return JSON.parse(observation({pair,actions,rows:[],remaining:60000,windowRemainingMs:60000,
        gap:false,feedback:null,recall:'',recallLog:log,...extra}));
}

test('restored recall hits obey the same visibility rules before replacing live history',()=>{
    const invitation={event:'explosion_invitation',seq:'1',window_id:'6',target:0,period:'day/1'};
    const dream={event:'knowledge',kind:'dream_activity',seq:'1',window_id:'7',day:1,night:2,target:0,acted:false,period:'night/2'};
    const entries=[
        {source:'public',event:{...invitation,actor:9,source:{seat:9}}},
        {source:'private',event:{...dream,actor:9,targets:[9]}},
        {source:'public',event:{event:'death',seq:'2',seat:1,observed_window:'6'}},
    ];
    const saved=structuredClone(entries);
    const rows=entries.map(({source,event})=>({stream:source,event}));
    const expected=[{source:'public',event:invitation},{source:'private',event:dream},entries[2]];
    const receipt=step('old',entries);
    const log={calls:[]};
    recordRecalls(log,[receipt]);
    for (const view of [
        prompt({calls:[]},{rows,recentEvents:entries}),
        prompt({calls:[]},{rows,page:receipt.value}),
        prompt({calls:[]},{rows,feedback:{window:'8',steps:[receipt]}}),
        prompt(log,{rows}),
    ]) {
        assert.deepEqual(view.recentEvents ?? view.recalled ?? view.feedback?.steps[0].value.entries ?? view.recallEvidence.entries,expected);
        assert.equal(view.history[0].recent[0].ref,'public#1');
        assert.equal(view.history[1].recent[0].ref,'private#1');
        assert.deepEqual(entries,saved);
    }
});

test('earlier hits remain readable once across pages, frozen receipts, snapshots and abbreviated history',()=>{
    const text='完整原话'.repeat(18)+'末尾改投', secret='同序号私聊';
    const one=hit('1',text), two=hit('1',secret,'private');
    const frame={window:'4',version:'14',candidates:[1,3]};
    const change={...frame,signupWindow:'4',removed:[2]};
    const log={calls:[]};
    const first=step('A',[one,two],{snapshots:[frame,change]});
    const second=step('B',[two],{query:'private#1',snapshots:[frame]});
    recordRecalls(log,[first,first,second]);
    const frozen=structuredClone(log);
    const rows=[{stream:'public',event:{...one.event,channel:'game',window_id:'4'}},
        ...Array.from({length:20},(_,i)=>({stream:'public',event:{seq:String(i+2),event:'death',seat:0}}))];
    const view=prompt(log,{rows,feedback:{window:'8',steps:[second]},page:second.value});
    assert.equal(view.clock.recallRounds,2);
    assert.equal(view.clock.recallCalls,2);
    assert.deepEqual(view.recallEvidence,{entries:[one],snapshots:[change]});
    assert.deepEqual(view.feedback.steps[0].value,second.value);
    assert.equal(view.history[0].earlier[0].ref,'public#1');
    for (const original of [text,secret]) assert.equal(JSON.stringify(view).split(original).length-1,1);
    assert.deepEqual(log,frozen);
    assert.equal(JSON.stringify(prompt({calls:[]})).includes(secret),false);
});

test('identical counts do not hide a repaired period, a different event or a changed snapshot',()=>{
    const log={calls:[]}, frame={window:'4',version:'14',candidates:[1]};
    const record=(id,entry,snapshot=frame)=>{
        recordRecalls(log,[step(id,[entry],{snapshots:[snapshot]})]);
        return prompt(log).recallLog.calls.at(-1).repeated;
    };
    const item=hit('4','claim');
    assert.equal(record('A',{...item,event:{...item.event,period:null}}),undefined);
    assert.equal(record('B',item),undefined);
    assert.equal(record('C',hit('5','claim')),undefined);
    assert.equal(record('D',hit('5','claim'),{...frame,candidates:[2]}),undefined);
    assert.equal(record('E',hit('5','claim'),{...frame,candidates:[2]}),true);
    const events=prompt(log).recallEvidence.entries;
    assert.ok(events.some(r=>r.event.seq==='4' && r.event.period==='day/1'));
});

test('advice distinguishes uncertainty, zero hits, retries, fresh events and time pressure in every seat language',()=>{
    const log={calls:[]};
    recordRecalls(log,[step('A')]);
    for (const language of languages) {
        const t=translator(language);
        const advice=(extra={})=>prompt(log,{language,...extra}).task;
        assert.ok(prompt({calls:[]},{language}).task.includes(t('votePromptly')));
        assert.ok(advice().includes(t('recallEmpty')));
        assert.ok(advice({gap:true}).includes(t('recallUncertain')));
        const late=prompt(log,{language,timing:{count:2,lastMs:30250,totalMs:50500}});
        assert.ok(late.task.includes(t('actNow')));
        assert.equal(late.clock.previousRequestMs,30250);
        assert.equal(late.clock.averageRequestMs,25250);
        assert.ok(late.options.some(a=>a.action==='recall'));
        assert.ok(advice({requestsRemaining:0}).includes(t('actNow')));
    }
    recordRecalls(log,[step('B')]);
    assert.match(prompt(log).task,/条件和结果均与此前相同/);
    const fresh=prompt(log,{previous:{public:'3'},rows:[{stream:'public',event:{seq:'4',event:'death'}}]});
    assert.equal(fresh.clock.newEventsSinceLastRequest,1);
    assert.match(fresh.task,/有新事件/);
    assert.doesNotMatch(fresh.task,/与此前相同/);
    recordRecalls(log,[step('C',[],{unknownPeriod:true})]);
    assert.match(prompt(log).task,/日期不明/);
    recordRecalls(log,[{...step('D'),state:'failed'}]);
    assert.doesNotMatch(prompt(log).task,/上一轮回查|日期不明/);
});

test('listeners, private chat and pending receipts do not get a push to act',()=>{
    const log={calls:[]};
    recordRecalls(log,[step('A'),step('B')]);
    const late={requestsRemaining:0};
    const listener=player();
    Object.assign(listener.room.current_game,{speaker:3,phase:'day_speech'});
    const listening=prompt(log,{...late,pair:listener,actions:[{action:'wait'},{action:'sheriff_candidacy',standing:[false]}]});
    assert.match(listening.task,/旁听.*wait/);
    const pending={window:'8',steps:[{tool:'vote',state:'unconfirmed'}]};
    const automatic={window:'8',automatic:true,steps:[{tool:'pass',state:'success'}],modelBeforeAutomatic:pending};
    for (const view of [listening,prompt(log,{...late,actions:[{action:'game_chat',channel:'faction'},{action:'recall'}]}),
        prompt(log,{...late,feedback:pending}),prompt(log,{...late,feedback:automatic}),
        prompt(log,{...late,feedback:{window:'9',previousBatch:automatic}}),
        prompt(log,{...late,feedback:{window:'8',steps:[{tool:'end_speak',state:'speech_ended'}]}})])
        assert.doesNotMatch(view.task,/结束调查|本次请直接/);
});

test('storage pressure preserves move recovery and paging without changing the live log',async t=>{
    const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    const data=new Map();
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
        getItem:k=>data.get(k)??null,setItem(k,v){if(v.length>1800)throw Error('quota');data.set(k,v);},
    }});
    t.after(()=>previous?Object.defineProperty(globalThis,'sessionStorage',previous):delete globalThis.sessionStorage);
    const memory=new GameMemory('quota'), state=new WindowState('8');
    const command={id:'command',batchId:'B',index:1,tool:'vote',args:{target:3}};
    state.pendingBatch={window:'8',phase:'ready',offered:actions,remaining:[command],completed:[]};
    state.attempts=1;
    memory.restoreEvents([hit('1','x'.repeat(2000))]);
    saveCheckpoint(memory,state);
    assert.equal(readCheckpoint(memory.key).recentEvents,undefined);
    assert.equal(readCheckpoint(memory.key).pendingBatch.remaining[0].id,'command');
    assert.equal(memory.recentEvents.length,1);
    state.attempts=2;
    state.timing={count:2,totalMs:123,lastMs:85};
    const lookup=step('B',[hit('2','x'.repeat(2000))],{speaker:3,next:{public:'2',private:null,version:null}});
    state.pendingBatch={...state.pendingBatch,phase:'wire',completed:[lookup]};
    state.recalled=lookup.value;
    recordRecalls(state.recallLog,[lookup]);
    memory.notebook.pending.push({window:'7',phase:'ready',offered:actions,remaining:[],completed:[
        {...lookup,batchId:'A'},{id:'note',batchId:'A',index:1,tool:'append_note',args:{text:'keep'},state:'note_pending'}]});
    saveCheckpoint(memory,state);
    const saved=readCheckpoint(memory.key), restored=restoreWindow('8',saved,[]);
    assert.equal(restored.attempts,2);
    assert.deepEqual(restored.pendingBatch.remaining,[command]);
    assert.equal(recoverProgress(restored).receipt.state,'unconfirmed');
    assert.equal(restoreMemory(memory.key,saved).notebook.pending[0].completed[1].args.text,'keep');
    assert.deepEqual(restored.timing,state.timing);
    assert.equal(restored.recallLog.incomplete,true);
    assert.equal(restored.recallLog.evidence,undefined);
    assert.equal(state.recallLog.evidence.entries.length,1);
    assert.equal(state.pendingBatch.completed[0].value.entries[0].event.text.length,2000);
    memory.feedback={window:'8',steps:[lookup,{...command,state:'unconfirmed'}]};
    saveFeedback(memory);
    const feedback=readFeedback(memory.key);
    assert.equal(feedback.steps[1].state,'unconfirmed');
    assert.equal(feedback.steps[0].value,undefined);
    const view=prompt(restored.recallLog,{page:restored.recalled});
    assert.match(view.task,/不完整/);
    assert.equal(view.recalled,undefined,'missing evidence must not look like an empty result');
    assert.equal(view.recallPage.omittedCount,1);
    assert.equal(view.recallPage.nextBefore.public,'2');
    const english=prompt(restored.recallLog,{page:restored.recalled,language:'en'});
    assert.match(english.observedWindowGuide,/omittedCount counts records left out/);
    assert.ok(english.task.includes(translator('en')('recallUncertain')));
    assert.equal(restored.recalled.gap,true);
    recordRecalls(state.recallLog,Array.from({length:20},(_,i)=>step('C',[],{query:'seat '+i},i)));
    saveCheckpoint(memory,state);
    const minimal=restoreWindow('8',readCheckpoint(memory.key),[]);
    assert.deepEqual(minimal.recallLog,{calls:[],incomplete:true});
    assert.deepEqual(minimal.recalled.next,lookup.value.next);
    assert.match(prompt(minimal.recallLog,{page:minimal.recalled}).task,/不完整/);
    const pair=player([vote]);
    Object.assign(pair.room,{version:'17',public_seq:'2'});
    pair.self.private_seq='0';
    const history=['1','2'].map(seq=>({stream:'public',event:{seq,event:'chat',seat:3,text:'line '+seq}}));
    const next=await recall({args:{query:'更早'}},{window:'8'},{
        session:{pair,history,client:{recordings:{},history:async()=>history}},
        state:restored,memory,evidenceFrames:[],active:()=>true,currentTurn:()=>true,checkpoint:()=>{},withArchiveTime:work=>work(),
    });
    assert.equal(next.value.page,2);
    assert.equal(next.value.speaker,3);
    assert.deepEqual(next.value.entries.map(row=>row.event.seq),['1']);
});

test('the next worker and archive see the same timed context after a rehost, including dispatched timeouts but excluding queue time',async t=>{
    const original=Object.getOwnPropertyDescriptor(globalThis,'Worker');
    let worker,wire,now=0;
    t.mock.method(performance,'now',()=>now);
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:class {
        constructor(){worker=this;}
        postMessage(data){if(data.observation)wire=data.observation;}
        terminate(){}
    }});
    t.after(()=>original?Object.defineProperty(globalThis,'Worker',original):delete globalThis.Worker);
    const pair=player([vote]);
    Object.assign(pair.room,{version:'17',public_seq:'1'});
    pair.room.current_game.phase='exile_vote';
    pair.self.private_seq='0';
    const history=[{stream:'public',event:{seq:'1',event:'chat',channel:'game',seat:3,text:'公投原文',window_id:'8'}}];
    const session={history,pair,online:true,deadline:60000,client:{recordings:{},history:async()=>history}};
    let state=new WindowState('8'), memory=new GameMemory('');
    async function request(delay,ok=true){
        const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
        const work=requestDecision(runner,{config:{provider:'deepseek',model:'mock',language:'zh-Hans',reasoningEffort:'low',apiKey:'fake'},
            menu:[vote],permit:state.budget(),passive:false,count:()=>{}});
        now+=200;
        worker.onmessage({data:{ready:true}});
        now+=75; // A grant still waiting for the Worker is not model time.
        worker.onmessage({data:{dispatched:true,sentAt:performance.timeOrigin+now}});
        now+=delay;
        worker.onmessage({data:ok?{ok:true,calls:[{id:'lookup',index:0,tool:'recall',args:{query:'public#1'}}]}:
            {ok:false,reason:'timeout',detail:'timeout'}});
        const reply=await work;
        assert.equal(reply.entry.input,decisionPrompt(wire).prompt);
        assert.equal(reply.entry.promptVersion,57);
        assert.equal(reply.entry.queuedMs,275);
        if (ok) await runner.execute(reply.batch,undefined,false);
        return JSON.parse(reply.entry.input);
    }
    const first=await request(2000);
    assert.match(first.task,/建议在 10 秒内决定.*没有足以改变判断的新关键证据时，不要回查，立即调用 vote/);
    assert.equal(first.clock.previousRequestMs,undefined);
    assert.equal(first.clock.remainingMs,50000);
    assert.equal(first.clock.windowRemainingMs,60000);
    const saved=JSON.parse(JSON.stringify(checkpoint(memory,state)));
    memory=restoreMemory('',saved);
    state=restoreWindow('8',saved,[]);
    assert.equal(state.timing.count,1);
    const second=await request(12000);
    assert.doesNotMatch(second.task,/建议在|一次查齐/);
    assert.match(second.task,/立即调用 vote/);
    assert.equal(second.clock.previousRequestMs,2000);
    assert.match(second.task,/上次请求用时约 2 秒，当前可用推理时间约 47.7 秒/);
    assert.equal(second.clock.newEventsSinceLastRequest,0);
    assert.match(second.task,/已回查 1 轮/);
    const third=await request(1500,false);
    assert.equal(third.clock.previousRequestMs,12000);
    assert.equal(third.clock.averageRequestMs,7000);
    assert.equal(third.recallLog.calls.at(-1).repeated,true);
    assert.deepEqual(state.timing,{count:3,totalMs:15500,lastMs:1500});
    assert.equal(state.attempts,3);
    state=restoreWindow('8',JSON.parse(JSON.stringify(checkpoint(memory,state))),[]);
    const fourth=await request(1000);
    assert.equal(fourth.clock.previousRequestMs,1500);
    assert.equal(fourth.clock.averageRequestMs,5167);
    memory=restoreMemory('',saved,undefined,{window:'9'});
    state=restoreWindow('9',saved,[]);
    assert.equal(state.timing,undefined);
    pair.room.window_id=pair.room.current_game.window_id='9';
    const next=await request(500,false);
    assert.equal(next.recentEvents[0].event.text,'公投原文');
    assert.equal(next.history[0].recent[0].ref,'public#1');
    assert.equal(next.clock.recallRounds,0);
    assert.equal(next.recallPage,undefined);
    assert.equal(next.clock.previousRequestMs,undefined);
    assert.equal(state.timing.count,1);
    assert.equal(state.recallLog.evidence,undefined);
});

test('only successful numbered hits refresh the last 24 across windows, independently of notes',async()=>{
    const memory=new GameMemory('one');
    const notes=Array.from({length:16},(_,i)=>({id:String(i),text:'😀'.repeat(200)}));
    await memory.notebook.load({notebook:async()=>({notes})},'game','stream');
    const hits=Array.from({length:30},(_,i)=>hit(String(i+1),'full '+(i+1)));
    const frame={window:'4',version:'15',candidates:[3]};
    const state=new WindowState('8');
    const batch=[step('A',hits.slice(0,24)),step('A',hits.slice(24),{snapshots:[frame]},1),
        step('A',[hits[6]],{},2),step('A',[hit('7','private','private')],{},3)];
    recordRecalls(state.recallLog,batch);
    recordRecalls(state.recallLog,[...batch,step('B',[]),{...step('C',[hits[7]]),state:'failed'}]);
    const current=prompt(state.recallLog,memory.promptMemory());
    assert.equal(current.recallEvidence.entries.length,31);
    assert.deepEqual(current.recallEvidence.snapshots,[frame]);
    assert.equal(current.clock.recallCalls,6);
    assert.equal(memory.recentEvents,undefined);
    memory.rememberWindow(state.recallLog);
    const expected=[...hits.slice(8),hits[6],hit('7','private','private')];
    assert.deepEqual(memory.recentEvents,expected);
    const first=prompt({calls:[]},memory.promptMemory());
    assert.deepEqual(first.notes,notes);
    assert.deepEqual(first.recentEvents,expected);
    assert.equal(first.recalledSnapshots,undefined);
    assert.equal(first.recallEvidence,undefined);
    assert.equal(first.clock.recallCalls,0);
    const log={calls:[]};
    recordRecalls(log,[step('D',[hits[8]]),step('E',[hits[0]])]);
    memory.rememberWindow(log);
    memory.rememberWindow({calls:[]});
    assert.deepEqual(memory.recentEvents,[...expected.slice(2),hits[8],hits[0]]);
    assert.deepEqual(memory.notebook.notes,notes);
    assert.equal(new GameMemory('other').recentEvents,undefined);
});

test('rehosting promotes a departing window once and keeps the same window log, page and order intact',()=>{
    const memory=new GameMemory('one'), state=new WindowState('8');
    const original=[hit('4','first'),hit('8','second')];
    memory.restoreEvents(original);
    const call=step('A',[hit('4','first'),hit('9','third')],{snapshots:[{window:'3',version:'12'}]});
    recordRecalls(state.recallLog,[call]);
    state.attempts=1;
    state.recalled=call.value;
    const saved=JSON.parse(JSON.stringify(checkpoint(memory,state)));
    const resume=(window,source=saved)=>restoreMemory('one',source,undefined,{window});
    const same=resume('8'), live=restoreWindow('8',saved,[]);
    assert.deepEqual(same.recentEvents,original);
    assert.deepEqual(live.recalled,call.value);
    assert.equal(live.recallLog.evidence.snapshots.length,1);
    same.rememberWindow(live.recallLog);
    const next=resume('9'), empty=restoreWindow('9',saved,[]);
    assert.deepEqual(next.recentEvents,[original[1],...call.value.entries]);
    assert.deepEqual(next.recentEvents,same.recentEvents);
    assert.equal(empty.recalled,undefined);
    assert.equal(empty.attempts,0);
    assert.deepEqual(empty.recallLog.calls,[]);
    assert.deepEqual(resume('10',checkpoint(next,empty)).recentEvents,next.recentEvents);
    assert.equal(resume('8',{window:'8',count:0}).recentEvents,undefined);
    assert.equal(resume('9',{...saved,recentEvents:[{source:'public',event:{}}],recallLog:{calls:[{...saved.recallLog.calls[0],
        hits:{entries:[99],snapshots:[]}}],evidence:saved.recallLog.evidence}}).recentEvents,undefined);
});

test('long prior texts beat history excerpts and are shared with same-window pages and receipts',()=>{
    const text='原话😀'.repeat(1200)+'句尾', entry=hit('1',text);
    const rows=[{stream:'public',event:entry.event},...Array.from({length:18},(_,i)=>({
        stream:'public',event:{seq:String(i+2),event:'death'}}))];
    const receipt=step('A',[entry]), log={calls:[]};
    recordRecalls(log,[receipt]);
    for(const extra of [{},{page:receipt.value},{feedback:{window:'8',steps:[receipt]}}]){
        const view=prompt(Object.keys(extra).length ? log : {calls:[]},{rows,recentEvents:[entry],...extra});
        assert.equal(JSON.stringify(view).split(text).length-1,1);
        assert.equal(view.history[0].earlier[0].ref,'public#1');
        if(Object.keys(extra).length)assert.equal(view.recentEvents,undefined);
        else assert.equal(view.recentEvents[0].event.text,text);
    }
});

test('all languages use the calibrated inference budget from the very first short request',()=>{
    const log={calls:[]};
    recordRecalls(log,[step('A')]);
    for(const language of languages){
        const t=translator(language);
        for(const remaining of [65000,64998,50000,10000,751]){
            const hint=t('shortDecision',{seconds:Math.ceil(remaining/1000)});
            for(const calls of [log,{calls:[]}]){
                const view=prompt(calls,{language,remaining,windowRemainingMs:remaining+10000});
                assert.ok(view.task.includes(hint));
                assert.equal(view.task.includes(t('actNow')),remaining<=10000);
                assert.ok(view.task.includes(t('votePromptly')));
                assert.ok(!view.task.includes(t('recallIfNeeded')));
                assert.equal(view.clock.remainingMs,remaining);
                assert.ok(view.options.some(o=>o.tool==='recall'));
            }
        }
        const short=t('shortDecision',{seconds:50});
        for(const extra of [{passive:true},{actions:[{action:'game_chat',channel:'faction'}]},
            {feedback:{window:'8',steps:[{state:'unconfirmed',tool:'vote'}]}}])
            assert.ok(!prompt(log,{language,remaining:50000,...extra}).task.includes(short));
        const long=prompt({calls:[]},{language,remaining:65001,windowRemainingMs:75001});
        assert.ok(!long.task.includes(t('shortDecision',{seconds:66})));
        assert.ok(long.task.includes(t('decisionTarget',{seconds:10})));
    }
});

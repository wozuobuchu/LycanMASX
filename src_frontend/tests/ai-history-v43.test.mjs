import assert from 'node:assert/strict';
import test from 'node:test';
import { startBatch } from '../src/ai/batch.ts';
import { recallPage } from '../src/ai/context/recall.ts';
import { checkpoint, restoreWindow } from '../src/ai/decision-recovery.ts';
import { DecisionRunner } from '../src/ai/decision-runner.ts';
import { GameMemory } from '../src/ai/game-memory.ts';
import { WindowState } from '../src/ai/seat-state.ts';
import { parseToolInput, toolInput } from '../src/ai/tool-input.ts';
import { observation } from '../src/ai/turn.ts';
import { player } from './ai-turn/fixtures.mjs';

const row = (seq,data,stream='public') => ({stream,event:{seq:String(seq),...data}});
const opening = (seq,id,day,night,phase='day_speech') =>
    row(seq,{event:'window_opened',window_id:String(id),day,night,phase});
const chat = (seq,id,seat,text,channel='game') =>
    row(seq,{event:'chat',window_id:String(id),seat,text,channel},channel==='game'?'public':'private');
const prompt = (rows,extra={}) => JSON.parse(observation({pair:player(),actions:[{action:'recall'}],rows,
    remaining:45000,gap:false,feedback:'',recall:'',...extra}));

test('time comes from the referenced window before trimming and follows the report for private knowledge',()=>{
    const rows=[chat(1,2,0,'secret','faction'),opening(1,2,0,1,'night_actions'),opening(2,3,1,1,'sheriff_speech'),
        chat(3,3,3,'campaign'),opening(4,4,1,1,'last_words'),chat(5,4,3,'goodbye'),
        row(2,{event:'knowledge',window_id:'2',day:1,night:2,kind:'skill_choice'},'private'),
        ...Array.from({length:48},(_,i)=>chat(i+6,4,3,'long day'))];
    const view=prompt(rows);
    assert.equal(view.history[0].earlier[0].period,'day/1');
    assert.equal(view.windowPhases['4'],'last_words');
    assert.equal(view.history[0].omittedCount,5);
    assert.deepEqual(view.history[1].recent.map(e=>e.period),['night/1','night/2']);
    const lookup=query=>recallPage(rows,query).entries.map(r=>r.event);
    assert.equal(lookup('public#3')[0].period,'day/1');
    assert.equal(lookup('public#5')[0].phase,'last_words');
    assert.equal(lookup('private#1')[0].period,'night/1');
    const missing=rows.filter(r=>r.event.event!=='window_opened');
    assert.equal(prompt(missing).history[1].recent[0].period,null);
    const filtered=recallPage(missing,{period:'night/1',speaker:0});
    assert.equal(filtered.unknownPeriod,true);
    assert.deepEqual(filtered.entries,[]);
    assert.equal(prompt([chat(1,8,0,'current','collaboration')]).history[1].recent[0].period,'night/2');
    const cards=[opening(1,2,0,1,'night_actions'),row(2,{event:'death',seat:0}),row(3,{event:'card_revealed',seat:0,role:'seer'})];
    assert.equal(recallPage(cards,'窗口2').entries.length,3);
    assert.equal(recallPage(cards,{period:'night/1'}).entries.length,1);
});

test('layout distinguishes truncated chat, intact verdicts and omitted events on each stream',()=>{
    const prefix='🐺'.repeat(32);
    const rows=[opening(1,5,2,2),chat(2,5,0,prefix),chat(3,5,0,prefix+'改投9号'),
        row(4,{event:'ballots',window_id:'5',votes:Array.from({length:12},(_,seat)=>({seat,target:0}))}),
        ...Array.from({length:45},(_,i)=>chat(5+i,5,0,prefix+'recent'))];
    const {earlier,recent,omittedCount}=prompt(rows).history[0];
    assert.equal(omittedCount,1);
    assert.equal(earlier.length,32);
    assert.equal(recent.length,16);
    assert.equal(earlier[0].truncated,undefined);
    assert.equal(earlier[1].truncated,true);
    assert.equal(earlier[1].text,prefix);
    assert.equal(earlier[2].votes.length,12);
    assert.equal(earlier.at(-1).seq,'33');
    assert.equal(recent[0].seq,'34');
    assert.equal(recent[0].text,prefix+'recent');
    const hits=recallPage(rows,{query:'改投',period:'day/2',channel:'game',speaker:0});
    assert.equal(hits.entries[0].event.text,prefix+'改投9号');
});

test('a chat omits only a sender ID that the seat roster can reproduce',()=>{
    const pair=player();
    pair.room.current_game.participants[0].user_id='42';
    const rows=['42','43'].map((sender,i)=>row(i+1,{...chat(1,8,3,'test').event,seq:String(i+1),sender}));
    const view=prompt(rows,{pair});
    assert.deepEqual(view.history[0].recent.map(e=>[e.seat,e.sender]),[[3,undefined],[3,'43']]);
    assert.equal(view.roster[0].user_id,'42');
    assert.equal(rows[0].event.sender,'42');
});

test('combined recall constrains original speech and validates arguments while keeping seat zero',()=>{
    const input=toolInput({action:'recall'});
    for(const args of [{period:'night/1'},{speaker:0},{channel:'game'},{query:'public#5'},
        {period:'day/2',speaker:0,query:'改投',channel:'game'}])
        assert.deepEqual(parseToolInput(input,args),{args});
    for(const args of [{},{query:' '},{period:'day/0'},{period:'day/01'},{channel:'private'},{speaker:-1},{speaker:'3'}])
        assert.ok(parseToolInput(input,args).invalid);
    const rows=[opening(1,2,1,1),chat(2,2,0,'改投'),opening(3,4,2,2),chat(4,4,0,'改投9号'),
        chat(5,4,3,'0号改投'),chat(6,4,0,'无关'),chat(1,4,0,'改投','faction'),
        row(7,{event:'ballots',votes:[{seat:2,target:0}],window_id:'4'})];
    const page=recallPage(rows,{period:'day/2',speaker:0,query:'改投',channel:'game'});
    assert.deepEqual(page.entries.map(r=>r.event.seq),['4']);
    assert.equal(recallPage(rows,'0号').entries.length,5);
    assert.equal(recallPage(rows,{speaker:0}).entries.length,4);
    assert.equal(recallPage(rows,{query:'窗口4',channel:'game'},undefined,[{window:'4',version:'1'}]).snapshots.length,0);
    const poison={event:'knowledge',skill:'poison',skill_instance_id:'42'};
    const gifted=[row(1,{...poison,kind:'skill_received',day:0,night:1},'private'),
        row(2,{...poison,kind:'skill_choice',day:1,night:2,targets:[0]},'private')];
    assert.deepEqual(recallPage(gifted,'毒药').entries.map(r=>r.event.seq),['1']);
    assert.deepEqual(recallPage(gifted,{query:'毒药',period:'night/2'}).entries.map(r=>r.event.seq),['2']);
});

test('overlapping lookups share full events in one request without changing receipts or merging streams',()=>{
    const text='完整发言'.repeat(12)+'改投9号';
    const rows=[opening(1,2,1,1),chat(2,2,3,text),chat(2,2,3,text,'faction'),
        ...Array.from({length:17},(_,i)=>chat(3+i,2,4,'other'))];
    const step=(query,filters={})=>({tool:'recall',state:'success',
        value:{query,...filters,gap:false,...recallPage(rows,{query,...filters})}});
    const steps=[step('',{speaker:3,channel:'game'}),step('改投'),step('public#2')];
    const page=steps[2].value, feedback={steps,window:'8',previousBatch:{window:'7',steps:[step('private#2')]}};
    const saved=structuredClone(feedback);
    const v=prompt(rows,{page,recall:page.query,feedback});
    assert.equal(JSON.stringify(v).split(text).length-1,2,'same text, separate public and private events');
    assert.equal(v.feedback.steps[0].value.entries[0].event.text,text);
    assert.equal(v.history[0].earlier[1].ref,'public#2');
    assert.equal(v.history[1].recent[0].ref,'private#2');
    assert.equal(v.feedback.steps[1].value.entries[0].event.ref,'public#2');
    assert.equal(v.feedback.steps[2].value.entries[0].event.ref,'public#2');
    assert.equal(v.feedback.previousBatch.steps[0].value,undefined,'old receipts must not restore evicted entries');
    assert.deepEqual(v.feedback.steps.map(s=>s.value.entries.length),[1,2,1]);
    assert.deepEqual(feedback,saved);
    const again=prompt(rows,{page,recall:page.query});
    assert.equal(again.recalled[0].event.text,text);
});

test('different kinds of the same snapshot stay distinct and every repeated frame resolves locally',()=>{
    const frames=[{window:'4',version:'5',candidates:[2]},{window:'4',version:'5',signupWindow:'2',candidates:[2],added:[2]}];
    const value={query:'窗口4',gap:false,entries:[],snapshots:frames};
    const step={tool:'recall',state:'success',value};
    const view=prompt([],{feedback:{window:'8',steps:[step,structuredClone(step)]}});
    const [a,b]=view.feedback.steps.map(s=>s.value.snapshots);
    assert.notEqual(a[0].refId,a[1].refId);
    assert.deepEqual(b.map(x=>x.ref),a.map(x=>x.refId));
    assert.ok(frames.every(x=>!('refId' in x)));
});

test('a repaired timeline adds evidence to references without rewriting an earlier lookup',()=>{
    const missing=[chat(2,2,3,'original speech'),row(3,{event:'death',seat:4})];
    const page={query:'',gap:true,...recallPage(missing,{})};
    const feedback={window:'8',steps:[{tool:'recall',state:'success',value:page}]};
    const rows=[opening(1,2,1,1),...missing,...Array.from({length:46},(_,i)=>chat(i+4,3,3,'other'))];
    const view=prompt(rows,{page,feedback});
    const [speech,death]=view.history[0].earlier;
    assert.deepEqual(speech,{seq:'2',ref:'public#2',period:'day/1'});
    assert.deepEqual(death,{seq:'3',ref:'public#3',observed_window:'2'});
    assert.equal(view.windowPhases['2'],'day_speech');
    assert.equal(view.feedback.steps[0].value.entries[0].event.period,null);
    assert.equal(view.feedback.steps[0].value.entries[1].event.observed_window,null);
    assert.equal(JSON.stringify(view).split('original speech').length-1,1);
});

test('a seat can batch, restore and page a filtered recall without losing a miss, failure or frozen limit',async()=>{
    const rows=[opening(1,2,1,1),chat(2,2,0,'改投 first'),opening(3,3,2,2),
        ...Array.from({length:27},(_,i)=>chat(i+4,3,0,'改投 '+i))];
    const pair=player();
    Object.assign(pair.room,{version:'11',public_seq:'30'});
    pair.self.private_seq='0';
    const session={online:true,pair,history:rows,deadline:performance.now()+60000,
        client:{recordings:{},history:async()=>[...rows,chat(31,3,0,'改投 future')]}};
    const memory=new GameMemory('');
    let state=new WindowState('8');
    const run=async(batchId,...queries)=>{
        const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
        const calls=queries.map((args,index)=>({args,tool:'recall',id:String(index),batchId,index}));
        const result=await runner.execute(startBatch('8',calls,[{action:'recall'}]),undefined,false);
        return result.steps;
    };
    const query={query:'改投',period:'day/2',speaker:0,channel:'game'};
    const steps=await run('batch1',{query:'更早'},{query:'not here'},{...query,period:'day/1'},query);
    assert.deepEqual(steps.map(s=>s.state),['failed','success','success','success']);
    assert.deepEqual(state.recallLog.calls.map(c=>c.count),[undefined,0,1,24]);
    assert.equal(state.recalled.entries.at(-1).event.text,'改投 26');
    const saved=JSON.parse(JSON.stringify(checkpoint(memory,state)));
    state=restoreWindow('8',saved,[]);
    const [older]=await run('batch2',{query:'更早'});
    assert.deepEqual(older.value.entries.map(r=>r.event.text),['改投 0','改投 1','改投 2']);
    assert.equal(older.value.page,2);
    const [again]=await run('batch3',query);
    assert.equal(again.value.page,1);
    assert.equal(again.value.entries.length,24);
    const view=prompt(rows,{page:state.recalled,recall:query.query,recallLog:state.recallLog});
    assert.equal(view.recallLog.calls.length,6);
    assert.equal(view.recallLog.calls[4].period,'day/2');
    assert.equal(view.recallLog.calls[4].speaker,0);
    assert.equal(view.recallLog.calls[4].channel,'game');
    assert.equal(view.recallLog.calls[4].repeated,undefined,'an earlier page is a different search');
    assert.equal(view.recallLog.calls[5].repeated,true,'the first page survives rehosting');
    assert.deepEqual(view.recallEvidence.entries.map(r=>r.event.text),['改投 first','改投 0','改投 1','改投 2']);
    assert.equal(view.clock.recallRounds,3);
    assert.equal(view.clock.recallCalls,6);
    assert.equal('hits' in view.recallLog.calls[5],false);
    assert.equal('batchId' in view.recallLog.calls[4],false);
    assert.deepEqual(restoreWindow('9',saved,[]).recallLog.calls,[]);
    assert.equal(JSON.stringify(view).includes('future'),false);
});

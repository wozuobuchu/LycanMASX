import assert from 'node:assert/strict';
import test from 'node:test';
import { setImmediate as tick } from 'node:timers/promises';
import { actionResult } from '../../src/ai/action-result.ts';
import { exhausted } from '../../src/ai/budget.ts';
import { advanceBatch, batchOutcome, executeBatch, startBatch, stopsBatch } from '../../src/ai/batch.ts';
import { checkpoint, ownsSavedWrite, recoverProgress, restoreMemory, restoreWindow } from '../../src/ai/decision-recovery.ts';
import { DecisionRunner } from '../../src/ai/decision-runner.ts';
import { acknowledgeFeedback, afterRound, correctDecision, mergeFeedback, noteFeedback, roundOutcome } from '../../src/ai/decision-feedback.ts';
import { GameMemory } from '../../src/ai/game-memory.ts';
import { WindowState } from '../../src/ai/seat-state.ts';
import { ActionQueue } from '../../src/protocol/actions.ts';
import { GameError } from '../../src/protocol/messages.ts';
import { editNotebook, emptyNotebook } from '../../src/storage/notebook.ts';
import { toolPolicy } from '../../src/ai/tool-policy.ts';
import { noteBatch, ballotCall, player } from './fixtures.mjs';

test('every tool has a local execution policy and only notebook writes survive a closed window',async()=>{
    const groups=[['set_speech_direction','recall','update_note','append_note','delete_note'],['speak','faction_chat','collaboration_chat_21'],['use_skill_7','vote','sheriff_candidacy','reply_32'],
        ['pass'],['wait'],['end_speak']];
    const names=groups.flat();
    for(const [priority,tools] of groups.entries())for(const tool of tools){
        const policy=toolPolicy(tool);
        assert.equal(policy.priority,priority,tool);
        assert.equal(policy.stopOnFailure,['speak','use_skill_7','vote','sheriff_candidacy','pass','wait','end_speak'].includes(tool),tool);
        assert.equal(policy.allowAfterWindow,['append_note','update_note','delete_note'].includes(tool),tool);
        assert.equal(policy.executor,tool==='set_speech_direction'?'direction':tool.endsWith('_note')?'note':tool==='recall'||tool==='wait'?tool:'game',tool);
    }
    assert.equal(toolPolicy('unrecognized').allowAfterWindow,false);
    const calls=names.map((tool,index)=>({tool,index,id:String(index),batchId:'saved',args:{allowAfterWindow:true},allowAfterWindow:true}));
    const live=names.map(action=>({action}));
    const saved=JSON.parse(JSON.stringify(startBatch('1',calls,live)));
    const ran=[];
    const steps=await executeBatch(saved,()=>({window:'2',permissions:{live,passCompleted:false}}),async call=>{
        ran.push(call.tool);
        return {state:'success',detail:'ok'};
    },()=>{},async()=>{});
    assert.deepEqual(ran,['update_note','append_note','delete_note']);
    assert.ok(steps.filter(s=>!s.tool.endsWith("_note")).every(step=>step.state==='expired'));
});

for (const changed of [false,true]) test('an offline recall lets a note commit once before reconnecting in '+
    (changed?'another window':'the same window'),async t=>{
    const vote={action:'vote',candidates:[3,null]}, pair=player([vote]);
    Object.assign(pair.room,{version:'3',public_seq:'0'});
    pair.self.private_seq='0';
    const events=[], state=new WindowState('8'), memory=new GameMemory('');
    const recordings={async writeNote(game,stream,window,step,edit){
        events.push([edit.tool,game,stream,window,step]);
        return editNotebook(emptyNotebook(),window,step,edit);
    }};
    const queue={receiptFor(){},submitTracked(action,args,step){
        events.push([action.action,args,step]);
        return {finished:Promise.resolve(true),receipt:()=>({state:'accepted',sequence:'4'})};
    }};
    const deadline=performance.now()+30000;
    const session={pair,deadline,online:true,history:[],queue,client:{recordings}};
    const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    const batch=noteBatch('8','mixed',['vote',ballotCall.args],['recall',{query:'发言'}],
        ['append_note',{text:'先记下来'}],['append_note',{},'bad note'],['delete_note',{note_id:1}]);
    batch.offered=[vote,{action:'recall'},{action:'append_note'}];
    Object.assign(session,{online:false,pair:null,deadline:null});
    runner.notify();
    const execution=runner.execute(batch,undefined,false);
    await tick();
    const write=['append_note','7','10','8',{batchId:'mixed',index:2}];
    assert.deepEqual(events,[write]);
    assert.equal(state.pendingBatch.remaining[0].tool,'recall');
    const live=structuredClone(pair);
    if (changed) live.room.window_id=live.room.current_game.window_id='9';
    Object.assign(session,{online:true,pair:live,deadline,client:{recordings,async history(){events.push('read');return [];}}});
    runner.notify();
    const result=await execution;
    assert.equal(result.steps[1].state,changed?'note_pending':'success');
    assert.equal(memory.notebook.busy,changed);
    const steps=await result.pending?.work ?? result.steps;
    const outcome=changed?'expired':'success';
    assert.deepEqual(steps.map(s=>[s.index,s.state]),[[1,outcome],[2,'success'],[3,'failed'],[4,'failed'],[0,outcome]]);
    assert.deepEqual(events,changed?[write]:[write,'read',['vote',ballotCall.args,{batchId:'mixed',index:0}]]);
    assert.equal(state.followUpReserved,!changed);
    assert.equal(state.recallLog.calls.length,1);
    assert.equal(state.pendingBatch,undefined);
});

test('a private stream change during replay leaves notes in the original archive and closes the other tools',async t=>{
    const vote={action:'vote',candidates:[3,null]}, pair=player([vote]);
    const state=new WindowState('8'), memory=new GameMemory(''), events=[];
    const archive=owner=>({async writeNote(game,stream,window,step,edit){
        events.push([owner,game,stream,window,step]);
        return editNotebook(emptyNotebook(),window,step,edit);
    }});
    const session={online:true,pair,historyPending:true,history:[],deadline:performance.now()+20000,
        client:{recordings:archive('original')}};
    const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
    t.after(()=>runner.cancel());
    const batch=noteBatch('8','mixed',['recall',{query:'发言'}],['append_note',{text:'已有判断'}],['vote',ballotCall.args]);
    batch.offered=[vote,{action:'recall'},{action:'append_note'}];
    const execution=runner.execute(batch,undefined,false);
    await tick();
    assert.deepEqual(events,[]);
    session.pair=structuredClone(pair);
    session.pair.self.private_stream_id='11';
    session.client={recordings:archive('new'),async history(){events.push('read');return [];}};
    session.queue={submitTracked(){events.push('submit');}};
    runner.notify();
    const {pending}=await execution;
    assert.deepEqual((await pending.work).map(s=>s.state),['expired','success','expired']);
    assert.deepEqual(events,[['original','7','10','8',{batchId:'mixed',index:1}]]);
    assert.equal(state.followUpReserved,false);
});

test('serialized and online batches consume the same receipts before moving to the next window or permission',()=>{
    const calls=['end_speak','sheriff_candidacy','speak','append_note'].map((tool,index)=>({tool,index,id:'call_'+index,batchId:'reply',args:{}}));
    const offered=calls.map(c=>({action:c.tool}));
    const permissions={live:offered,passCompleted:false};
    const start=startBatch('11',calls,offered,{version:'31'});
    const run=(reload,cross)=>{
        let progress=start, receipt, next;
        const executed=[];
        do {
            if(reload)progress=JSON.parse(JSON.stringify(progress));
            const window=cross && executed.includes(2)?'12':'11';
            next=advanceBatch(progress,{window,permissions},receipt);
            progress=next.progress;
            if(next.effect==='execute'){
                assert.equal(advanceBatch(progress,{window,permissions,replayPending:true}).effect,next.call.tool==='append_note'?'execute':'wait');
                executed.push(next.call.index);
                receipt={state:'success',detail:'ok',sequence:next.call.tool==='speak'?'41':undefined};
            } else if(next.effect==='apply')receipt=next.receipt;
        } while(next.effect!=='done');
        return {steps:progress.completed.map(s=>[s.index,s.state,s.sequence]),executed};
    };
    for(const cross of [true,false])assert.deepEqual(run(true,cross),run(false,cross));
    assert.deepEqual(run(true,true).executed,[3,2]);
    assert.deepEqual(run(true,true).steps.map(s=>s[1]),['success','success','expired','expired']);
    assert.deepEqual(run(true,false).executed,[3,2,1,0]);
    const vote={action:'vote'}, call={tool:'vote',batchId:'reply',index:0,id:'vote',args:{target:3}};
    const ballot=startBatch('11',[call],[vote]);
    const change=advanceBatch(ballot,{window:'11',permissions:{...permissions,live:[]}});
    assert.equal(change.effect,'apply');
    assert.equal(change.receipt.state,'failed');
    assert.equal(advanceBatch(ballot,{window:'11',permissions:{...permissions,live:[vote]}}).effect,'execute');
});

test('a sorted batch stops on its first blocking failure and the window budget counts model requests',async()=>{
    const calls=['end_speak','use_skill_2','speak','recall','append_note','reply_5','pass','wait'].map((tool,index)=>
        ({tool,index,id:String(index),args:{},invalid:tool==='reply_5',error:tool==='reply_5' ? 'choice 未提供，应填写 accept 或 reject' : undefined}));
    const submitted=[];
    const run=(calls,execute)=>{
        const live=calls.map(c=>({action:c.tool}));
        return executeBatch(startBatch('1',calls,live),()=>({window:'1',permissions:{live,passCompleted:false}}),execute,()=>{},async()=>{});
    };
    const steps=await run(calls,async c=>{
        submitted.push(c.tool);
        return c.tool==='use_skill_2' ? {state:'failed',detail:'invalid_target'} : {state:'success',detail:'已完成'};
    });
    assert.deepEqual(submitted,['recall','append_note','speak','use_skill_2']);
    assert.deepEqual(steps.map(s=>s.index),[3,4,2,1,5,6,7,0]);
    assert.deepEqual(steps.map(s=>s.state),['success','success','success','failed','skipped','skipped','skipped','skipped']);
    assert.equal(steps[3].detail,'invalid_target');
    assert.match(steps[4].detail,/前项未成功，未执行.*choice 未提供，应填写 accept 或 reject/);
    for (const waitOffered of [true,false]) {
        const batch=['end_speak','wait','speak'].map((tool,index)=>({tool,index,id:String(index),args:{},
            invalid:tool==='wait' && !waitOffered,error:tool==='wait' && !waitOffered ? '未提供此工具' : undefined}));
        const ordered=await run(batch,async()=>({state:'success',detail:'已完成'}));
        assert.deepEqual(ordered.map(s=>[s.tool,s.state]),[
            ['speak','success'],['wait',waitOffered ? 'success' : 'failed'],['end_speak',waitOffered ? 'success' : 'skipped'],
        ]);
    }
});

test('a failed tool only stops the remaining sorted calls when its local policy requires it',async()=>{
    const run=async(names,{errors=[],hidden=[],closed=false,receipt}={})=>{
        const calls=names.map((tool,index)=>({tool,index,id:String(index),batchId:'K',args:{},
            invalid:errors.includes(tool),error:errors.includes(tool)?'参数错误':undefined,stopOnFailure:tool==='recall'}));
        const offered=names.map(action=>({action})), live=offered.filter(a=>!hidden.includes(a.action));
        const batch=JSON.parse(JSON.stringify(startBatch('1',calls,offered)));
        const steps=await executeBatch(batch,()=>({window:closed?'2':'1',permissions:{live,passCompleted:false}}),
            async()=>({state:'success',detail:'ok'}),()=>{},async()=>{},receipt);
        return steps.map(s=>s.tool+'='+s.state);
    };
    assert.deepEqual(await run(['append_note','end_speak','reply_2','speak','recall','use_skill_1'],{errors:['recall','speak']}),
        ['append_note=success','recall=failed','speak=failed','reply_2=skipped','use_skill_1=skipped','end_speak=skipped']);
    assert.deepEqual(await run(['append_note','reply_7','reply_9','faction_chat','recall'],
        {hidden:['reply_7'],errors:['recall','faction_chat']}),
        ['append_note=success','recall=failed','faction_chat=failed','reply_7=failed','reply_9=success']);
    assert.deepEqual(await run(['append_note','vote'],{closed:true,errors:['vote']}),
        ['append_note=success','vote=expired']);
    assert.deepEqual(await run(['reply_7','reply_9'],{receipt:{state:'unconfirmed',detail:'核对中'}}),
        ['reply_7=unconfirmed','reply_9=skipped']);
    assert.deepEqual(await run(['reply_7','reply_9'],{receipt:{state:'failed',detail:'invalid_target'}}),
        ['reply_7=failed','reply_9=success']);
});

test('round accounting distinguishes partial progress from a blocking failure',()=>{
    const failed=tool=>({tool,state:'failed'}), ok=tool=>({tool,state:'success'});
    for(const tool of ['vote','wait','recall'])
        assert.equal(roundOutcome([failed('recall'),ok(tool)]),'incomplete');
    assert.equal(roundOutcome([ok('vote'),failed('append_note')]),'incomplete');
    assert.equal(roundOutcome([ok('speak'),failed('use_skill_3')]),'failed');
    assert.equal(roundOutcome([failed('recall'),failed('delete_note')]),'failed');
    assert.equal(roundOutcome([ok('speak'),ok('end_speak')]),'success');
    assert.equal(roundOutcome([{tool:'vote',state:'expired'}]),'incomplete');
});

test('transport failures preserve the decision streak without changing tool blocking or masking bad arguments',()=>{
    const failed=(tool,code)=>({tool,...actionResult({state:'failed',code},{})});
    const vote=failed('vote','retry_exhausted'), chat=failed('faction_chat','busy');
    assert.ok(stopsBatch(vote));
    assert.equal(stopsBatch(chat),false);
    assert.equal(batchOutcome([vote]),'retry_exhausted');
    for(const code of ['retry_exhausted','timeout','busy','disconnected','invalid_frame','invalid_reply','cancelled','replaced']){
        const step=failed('vote',code);
        assert.equal(step.state,'failed');
        assert.equal(afterRound(2,roundOutcome([step])),2,code);
    }
    const ok={tool:'append_note',state:'success'};
    assert.equal(roundOutcome([ok,vote,{tool:'end_speak',state:'skipped'}]),'incomplete');
    assert.equal(roundOutcome([chat,{tool:'vote',state:'success'}]),'incomplete');
    assert.equal(roundOutcome([chat,failed('vote','invalid_target')]),'failed');
    assert.equal(roundOutcome([{tool:'vote',state:'failed',detail:'retry_exhausted',invalid:true}]),'failed');
    assert.equal(roundOutcome([failed('vote','resource_exhausted')]),'failed');
});

test('a hosted ballot exhausts only its configured wire retries and keeps the window budget on restore',async()=>{
    for(const retries of [0,2]){
        const action={action:'vote',candidates:[3,null]}, step={batchId:'ballot',index:0};
        const pair={room:{room_id:'1',game_id:'2',window_id:'3',version:'4',running:true},
            self:{private_stream_id:'5',actions:[action],current_game:{last_sequence:null,submitted:[]}}};
        const writes=[];
        const client={settings:{retries},feed:{pair},refreshPair:async()=>pair,request:async(op,{data})=>{
            writes.push(data);
            throw new GameError('timeout');
        }};
        const queue=new ActionQueue(client,()=>{},undefined,true);
        const submission=queue.submitTracked(action,ballotCall.args,step);
        assert.equal(await submission.finished,false);
        assert.equal(writes.length,1+retries);
        assert.ok(writes.every(w=>w.sequence===writes[0].sequence));
        const receipt=submission.receipt();
        assert.equal(receipt.code,'retry_exhausted');
        assert.equal(receipt.protocolCheck.replays,retries);
        const state=new WindowState('3'), memory=new GameMemory('');
        state.attempts=10;
        state.history.base=2;
        state.pendingBatch=startBatch('3',[{...ballotCall,...step}],[action]);
        state.pendingBatch.phase='wire';
        const restored=restoreWindow('3',JSON.parse(JSON.stringify(checkpoint(memory,state))),[]);
        const recovered=recoverProgress(restored,receipt);
        assert.deepEqual(recovered.receipt,actionResult(receipt,ballotCall.args));
        const {progress}=advanceBatch(recovered.batch,{window:'3'},recovered.receipt);
        const saved=JSON.parse(JSON.stringify({...checkpoint(memory,restored),pendingBatch:progress}));
        const again=restoreWindow('3',saved,[]);
        again.history.rounds.set(step.batchId,roundOutcome(again.pendingBatch.completed));
        assert.equal(again.failures,2);
        assert.equal(exhausted(again.budget()),'requests');
    }
});

test('only unfinished deliveries cross windows and automatic moves until the seat dispatches its next prompt',()=>{
    const memory=new GameMemory('one'), state=new WindowState('4');
    const failed={...ballotCall,batchId:'A',transportIssue:'disconnected',state:'expired',detail:'stale_window'};
    const accepted={...failed,index:1,state:'success',detail:'ok'};
    const invalid={...failed,index:2,state:'failed',transportIssue:undefined,detail:'timeout',invalid:true};
    const previousBatch={window:'3',steps:[failed,accepted,invalid]};
    const first=mergeFeedback(undefined,{window:'4',previousBatch});
    assert.deepEqual(first.transportIssues,[{window:'3',batchId:'A',index:0,tool:'vote',reason:'disconnected',state:'expired',detail:'stale_window'}]);
    const automatic={window:'4',automatic:true,steps:[{...ballotCall,batchId:'B',transportFailure:true,state:'failed',detail:'busy'}]};
    const second=mergeFeedback(first,automatic);
    memory.feedback=mergeFeedback(second,{window:'5',requestFailed:true,detail:'timeout'});
    memory.feedback=mergeFeedback(memory.feedback,{window:'5',steps:[{...accepted,batchId:'C'}]});
    const issues=memory.feedback.transportIssues;
    assert.deepEqual(issues.map(row=>[row.window,row.reason]),[['3','disconnected'],['4','busy']]);
    assert.equal(restoreMemory('other').feedback,undefined);
    const saved=JSON.parse(JSON.stringify(checkpoint(memory,state)));
    assert.deepEqual(restoreMemory('one',saved).feedback.transportIssues,issues);
    const restored=restoreMemory('one',saved,JSON.parse(JSON.stringify(memory.feedback)));
    assert.deepEqual(restored.feedback.transportIssues,issues);
    const acknowledged=acknowledgeFeedback(restored.feedback,undefined,restored.feedback.transportIssues);
    assert.equal(restoreMemory('one',saved,JSON.parse(JSON.stringify(acknowledged))).feedback.transportIssues,undefined);
    const noted=noteFeedback(automatic,'4','B',[...automatic.steps,{batchId:'B',index:1,tool:'append_note',state:'success'}]);
    assert.equal(mergeFeedback(acknowledgeFeedback(second,undefined,second.transportIssues),noted).transportIssues,undefined);
});

test('a late receipt updates the original notice even after it was displaced or included in an older request',()=>{
    const ref={batchId:'A',index:0};
    const step={...ballotCall,...ref,transportIssue:'disconnected',state:'unconfirmed',detail:'checking',nextAction:'choose again'};
    const entry={window:'3',steps:[step],outcome:'checking'};
    const sent=mergeFeedback(undefined,entry);
    const current=mergeFeedback(sent,{window:'4',automatic:true,steps:[{...step,batchId:'B',transportIssue:'timeout'}]});
    const {feedback,resolved}=correctDecision(entry,current,ref,{state:'accepted'});
    assert.equal(resolved.nextAction,undefined);
    assert.equal(sent.transportIssues[0].state,'unconfirmed');
    const pending=acknowledgeFeedback(feedback,sent.corrections,sent.transportIssues);
    assert.deepEqual(pending.transportIssues.map(row=>[row.batchId,row.reason,row.state]),[
        ['A','disconnected','success'],['B','timeout','unconfirmed']]);
    assert.deepEqual(pending.corrections.map(row=>[row.batchId,row.state]),[['A','success']]);
    const delivered=acknowledgeFeedback(pending,pending.corrections,pending.transportIssues);
    assert.equal(delivered.corrections,undefined);
    assert.equal(delivered.transportIssues,undefined);
    const later=correctDecision(entry,acknowledgeFeedback(sent,undefined,sent.transportIssues),ref,{state:'failed',code:'invalid_target'});
    assert.equal(later.feedback.transportIssues,undefined);
    assert.equal(later.feedback.corrections[0].detail.includes('invalid_target'),true);
});

test('late backend errors correct the original command without turning a transport fault into a third failure',()=>{
    const ref={batchId:'A',index:0};
    const steps=[{...ballotCall,...ref,state:'unconfirmed',detail:'checking'}];
    const entry={window:'3',steps,outcome:'checking',priorFailures:2};
    for(const [receipt,expected] of [[{state:'failed',code:'busy'},2],[{state:'failed',code:'invalid_target'},3],[{state:'accepted'},0]]){
        const state=new WindowState('3');
        state.history.base=2;
        state.history.rounds.set('A',roundOutcome(steps));
        const update=correctDecision(entry,{window:'3',steps},ref,receipt);
        assert.equal(update.feedback.transportIssues?.[0]?.reason,receipt.code==='busy'?'busy':undefined);
        state.history.correct('A',update.steps);
        assert.equal(update.decision.failures,expected);
        assert.equal(state.failures,expected);
    }
});

test('a late vote correction preserves the earlier recall error and committed note',()=>{
    const batch=noteBatch('1','A',['recall',{query:'更早'}],['vote',{target:4}],['append_note',{text:'我的判断'}]);
    const steps=batch.remaining.map((call,i)=>({...call,state:['failed','success','unconfirmed'][i],detail:''}));
    const entry={window:'1',outcome:'等待确认',steps,priorFailures:2};
    const corrected=correctDecision(entry,{window:'1',steps},{batchId:'A',index:1},{state:'accepted'});
    assert.deepEqual(corrected.steps.map(s=>s.state),['failed','success','success']);
    assert.equal(corrected.decision.failures,2);
});

test('recordings prefer the game action to successful recall, wait and notebook tools',()=>{
    const step=(tool,state='success')=>({tool,state,detail:tool});
    assert.equal(batchOutcome([step('recall'),step('vote','expired'),step('append_note')]),'已过期');
    assert.equal(batchOutcome([step('faction_chat'),step('wait'),step('update_note')]),'faction_chat');
    assert.equal(batchOutcome([step('recall','failed'),step('append_note'),step('vote')]),'vote');
    assert.equal(batchOutcome([step('vote'),step('update_note','failed')]),'vote');
});

test('recovery accepts only a matching window, batch and step before settling an interrupted command',()=>{
    const state=new WindowState('3'), step={batchId:'A',index:0};
    state.pendingBatch=startBatch('2',[{...ballotCall,...step}],[{action:'vote'}]);
    state.pendingBatch.phase='wire';
    const receipt={window:'2',step,id:'cmd',action:{action:'vote'},args:ballotCall.args,state:'accepted'};
    for(const mismatch of [{window:'3'},{step:{...step,index:1}},{step:{...step,batchId:'B'}},
        {action:{action:'pass'}},{args:{target:2}},{args:{target:3,standing:true}}]){
        const write={...receipt,...mismatch};
        assert.equal(ownsSavedWrite(state.pendingBatch,write),false);
        assert.equal(recoverProgress(state,write).receipt.state,'unconfirmed');
    }
    const result=recoverProgress(state,receipt);
    assert.equal(result.receipt.state,'success');
    assert.equal(result.confirmed.commandId,'cmd');
    assert.equal(state.consumed.size,0);
});

test('restored preset orders and targetless skills match only the normalized command',()=>{
    const step={batchId:'A',index:0}, window='3';
    for(const [tool,action,args] of [
        ['reply_7',{action:'decision',decision_id:'7'},{choice:'counterclockwise'}],
        ['use_skill_4',{action:'use_skill',skill_instance_id:'4'},{}],
        ['use_skill_5',{action:'use_skill',skill_instance_id:'5'},{selected_skill:'poison',helpers:[1,3]}],
    ]){
        const batch=startBatch(window,[{...step,id:'a',tool,args}],[action]);
        const normalized={window,step,action,args:{targets:[],...args}};
        assert.equal(ownsSavedWrite(batch,normalized),true);
        assert.equal(ownsSavedWrite(batch,{...normalized,args:{...args,targets:[2]}}),false);
        if(args.choice)assert.equal(ownsSavedWrite(batch,{...normalized,args:{...normalized.args,choice:'clockwise'}}),false);
        if(args.helpers)assert.equal(ownsSavedWrite(batch,{...normalized,args:{...normalized.args,helpers:[3,1]}}),false);
    }
});

test('a missing wire receipt retains the interruption from its own checkpoint',()=>{
    const step={batchId:'B',index:0}, action={action:'vote'};
    const batch=startBatch('7',[{...ballotCall,...step}],[action]);
    const saved={window:'7',count:1,pendingBatch:{...batch,phase:'wire',transportIssue:'disconnected'}};
    const state=restoreWindow('8',JSON.parse(JSON.stringify(saved)),[]);
    const {receipt}=recoverProgress(state,undefined);
    assert.equal(receipt.state,'unconfirmed');
    assert.equal(receipt.transportIssue,'disconnected');
    const write={window:'7',step,action,args:ballotCall.args,state:'failed',code:'stale_window',transportIssue:'timeout'};
    assert.equal(recoverProgress(state,write).receipt.transportIssue,'timeout');
    assert.equal(recoverProgress(state,{...write,code:'invalid_target',transportIssue:undefined}).receipt.transportIssue,undefined);
    const {progress}=advanceBatch(state.pendingBatch,{window:'8'},receipt);
    const feedback=mergeFeedback(undefined,{window:'8',previousBatch:{window:'7',steps:progress.completed}});
    assert.deepEqual(feedback.transportIssues.map(row=>[row.window,row.reason,row.state]),[['7','disconnected','unconfirmed']]);
    saved.pendingBatch.transportIssue={reason:'disconnected'};
    assert.equal(restoreWindow('8',saved,[]).pendingBatch,undefined);
});

test('a late vote corrects the original step without changing earlier notes or a newer decision',()=>{
    const step={batchId:'A',index:0};
    const batch=noteBatch('1','A',['vote',{target:3}],['delete_note',{note_id:1}],['append_note',{text:'迟到'}]);
    const steps=batch.remaining.map((call,i)=>({...call,state:['expired','success','unconfirmed'][i],detail:''}));
    const entry={window:'1',steps,outcome:'待核对',priorFailures:2};
    const feedback=mergeFeedback({window:'1',steps},{window:'2',detail:'新一窗'});
    const result=correctDecision(entry,feedback,step,{state:'accepted'});
    assert.equal(result.decision.failures,2);
    assert.equal(correctDecision(result.decision,result.feedback,step,{state:'accepted'}),undefined);
    assert.deepEqual(result.feedback.previousBatch.steps.map(s=>s.state),['expired','success','success']);
    assert.deepEqual(result.feedback.corrections.map(s=>[s.window,s.tool,s.state]),[['1','vote','success']]);
    assert.equal(result.feedback.detail,'新一窗');
    assert.equal(result.feedback.window,'2');
});

test('display details cannot validate a malformed call or change the receipt of a reopened ballot',()=>{
    const live=[{action:'vote',candidates:[3]}], context={window:'1',permissions:{live,passCompleted:false}};
    for(const detail of ['','已受理','deadline_passed']){
        const invalid={...ballotCall,invalid:true,error:detail};
        const next=advanceBatch(startBatch('1',[invalid],live),context);
        assert.equal(next.receipt.state,'failed');
        const receipt={state:'vote_reopened',id:'cmd',code:detail,sequence:'6',protocolCheck:{lastSequence:'5'}};
        const reopened=actionResult(receipt,ballotCall.args);
        const unknown=actionResult({...receipt,state:'unknown'},ballotCall.args);
        assert.equal(reopened.invalidated,true);
        assert.equal(unknown.invalidated,undefined);
        assert.deepEqual(reopened.protocolCheck,receipt.protocolCheck);
    }
    assert.equal(exhausted({failures:0,count:10}),'requests');
    assert.equal(exhausted({failures:3,count:1}),'failures');
});

test('late automatic corrections follow the exact step even if another result has the same empty label',()=>{
    const step={batchId:'automatic',index:0};
    const steps=[{...ballotCall,...step,state:'unconfirmed',detail:''}];
    const entry={kind:'automatic',reason:'',window:'1',steps,outcome:''};
    const newer={...steps[0],batchId:'new'};
    const feedback={window:'2',automatic:true,detail:'',steps:[newer],
        previousBatch:{window:'1',steps,automatic:true,detail:''}};
    const result=correctDecision(entry,feedback,step,{state:'accepted'},'');
    assert.equal(result.feedback.detail,'');
    assert.deepEqual(result.feedback.steps,[newer]);
    assert.equal(result.feedback.previousBatch.steps[0].state,'success');
    assert.equal(result.feedback.previousBatch.detail,'，'+result.decision.outcome);
    assert.equal(correctDecision(result.decision,result.feedback,step,{state:'accepted'},''),undefined);
});

test('an incomplete validation checkpoint cannot turn a malformed handoff into a legal command',()=>{
    const live=[{action:'end_speech'}];
    const call={batchId:'B',index:0,id:'f',tool:'end_speak',args:{},error:''};
    const restore=c=>restoreWindow('5',{window:'5',count:1,pendingBatch:startBatch('5',[c],live)},[]).pendingBatch;
    assert.equal(restore(call),undefined);
    const batch=restore({...call,invalid:true});
    assert.equal(advanceBatch(batch,{window:'5',permissions:{live,passCompleted:false}}).receipt.state,'failed');
});

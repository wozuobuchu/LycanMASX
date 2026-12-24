import assert from 'node:assert/strict';
import test from 'node:test';
import { actionResult, holdsPendingBatch } from '../../src/ai/action-result.ts';
import { exhausted } from '../../src/ai/budget.ts';
import { advanceBatch, batchOutcome, executeBatch, startBatch } from '../../src/ai/batch.ts';
import { ownsSavedWrite, recoverProgress, restoreWindow } from '../../src/ai/decision-recovery.ts';
import { correctDecision, mergeFeedback, roundOutcome } from '../../src/ai/decision-feedback.ts';
import { WindowState } from '../../src/ai/seat-state.ts';
import { toolPolicy } from '../../src/ai/tool-policy.ts';
import { noteBatch, ballotCall } from './fixtures.mjs';

test('every tool has a local execution policy and only notebook writes survive a closed window',async()=>{
    const groups=[['recall','update_note','append_note','delete_note'],['speak','faction_chat','collaboration_chat_21'],['use_skill_7','vote','sheriff_candidacy','reply_32'],
        ['pass'],['wait'],['end_speak']];
    const names=groups.flat();
    for(const [priority,tools] of groups.entries())for(const tool of tools){
        const policy=toolPolicy(tool);
        assert.equal(policy.priority,priority,tool);
        assert.equal(policy.batchGroup,tool.endsWith('_note')?'notes':
            ['pass','wait','end_speak'].includes(tool)?null:tool.replace(/_\d+$/,''),tool);
        assert.equal(policy.stopOnFailure,['speak','use_skill_7','vote','sheriff_candidacy','pass','wait','end_speak'].includes(tool),tool);
        assert.equal(policy.allowAfterWindow,['append_note','update_note','delete_note'].includes(tool),tool);
        assert.equal(policy.executor,tool.endsWith('_note')?'note':tool==='recall'||tool==='wait'?tool:'game',tool);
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

test('serialized and online batches consume the same receipts before moving to the next window or permission',()=>{
    const calls=['end_speak','sheriff_candidacy','speak','append_note'].map((tool,index)=>({tool,index,id:'call_'+index,batchId:'reply',args:{}}));
    const offered=calls.map(c=>({action:c.tool}));
    const permissions={live:offered,passCompleted:false};
    const start=startBatch('11',calls,offered,{privateSeq:'31',waitBasis:'31'});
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
    for(const mismatch of [{window:'3'},{step:{...step,index:1}},{step:{...step,batchId:'B'}}]){
        const write={...receipt,...mismatch};
        assert.equal(ownsSavedWrite(state.pendingBatch,write),false);
        assert.equal(recoverProgress(state,write).receipt.state,'unconfirmed');
    }
    const result=recoverProgress(state,receipt);
    assert.equal(result.receipt.state,'success');
    assert.equal(result.confirmed.commandId,'cmd');
    assert.equal(state.consumed.size,0);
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

test('display details cannot validate a malformed call or determine whether a reopened ballot keeps its slot',()=>{
    const live=[{action:'vote',candidates:[3]}], context={window:'1',permissions:{live,passCompleted:false}};
    for(const detail of ['','已受理','deadline_passed']){
        const invalid={...ballotCall,invalid:true,error:detail};
        const next=advanceBatch(startBatch('1',[invalid],live),context);
        assert.equal(next.receipt.state,'failed');
        const receipt={state:'vote_reopened',id:'cmd',sequence:'6',protocolCheck:{lastSequence:'5'}};
        const reopened=actionResult(receipt,ballotCall.args);
        const unknown=actionResult({...receipt,state:'unknown'},ballotCall.args);
        assert.equal(holdsPendingBatch({...reopened,detail,nextAction:''}),false);
        assert.equal(holdsPendingBatch({...unknown,detail,nextAction:'相同提示'}),true);
        assert.equal(holdsPendingBatch({...reopened,detail,protocolCheck:{lastSequence:'6'}}),true);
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

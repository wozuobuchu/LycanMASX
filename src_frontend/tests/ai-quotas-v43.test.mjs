import assert from 'node:assert/strict';
import test from 'node:test';
import { actionMenu } from '../src/ai/action-menu.ts';
import { startBatch } from '../src/ai/batch.ts';
import { canDispatch } from '../src/ai/budget.ts';
import { checkpoint, restoreWindow } from '../src/ai/decision-recovery.ts';
import { DecisionRunner } from '../src/ai/decision-runner.ts';
import { GameMemory } from '../src/ai/game-memory.ts';
import { editNotebook, emptyNotebook, noteReceipt } from '../src/storage/notebook.ts';
import { player } from './ai-turn/fixtures.mjs';

test('a third speech, lookup and note can run in the same window after rehosting',async()=>{
    const pair=player([{action:'game_chat',channel:'game'},{action:'end_speech'}]);
    Object.assign(pair.room.current_game,{speaker:2,phase:'day_speech'});
    Object.assign(pair.room,{version:'1',public_seq:'1'});
    pair.self.private_seq='0';
    pair.self.chat.game='write';
    const history=[{stream:'public',event:{event:'chat',channel:'game',seq:'1',window_id:'8',seat:3,text:'核对这条发言'}}];
    let book=emptyNotebook();
    const recordings={
        async notebook(){return book;},
        async writeNote(game,stream,window,step,edit){return book=editNotebook(book,window,step,edit);}
    };
    const submitted=[];
    const queue={
        submitTracked(action,args,step){
            submitted.push(args.text);
            const receipt={state:'accepted',id:step.batchId,sequence:String(submitted.length)};
            return {finished:Promise.resolve(true),receipt:()=>receipt};
        },
        receiptFor(){return undefined;}
    };
    const session={pair,online:true,history,queue,deadline:performance.now()+60000,client:{recordings,async history(){return history;}}};
    const memory=new GameMemory('');
    await memory.notebook.load(recordings,'7','10');
    let state=restoreWindow('8',undefined,[]);
    for (const [index,query] of ['public#1','3号','核对'].entries()) {
        if (index===2) {
            const saved=structuredClone(checkpoint(memory,state));
            assert.ok(!('toolBatches' in saved));
            state=restoreWindow('8',{...saved,toolBatches:{speak:['A','B'],recall:['A','B']}},[]);
            assert.equal(state.attempts,2);
        }
        const menu=actionMenu(pair,session,memory,state);
        memory.notebook.offer(menu);
        menu.push({action:'recall'});
        const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
        const batchId=['A','B','C'][index];
        const calls=[['recall',{query}],['append_note',{text:batchId}],['speak',{text:batchId}]]
            .map(([tool,args],index)=>({tool,args,index,batchId,id:String(index)}));
        state.attempts++;
        const result=await runner.execute(startBatch('8',calls,menu),undefined,false);
        assert.deepEqual(result.steps.map(s=>[s.tool,s.state]),calls.map(c=>[c.tool,'success']));
        assert.equal(state.recalled.query,query);
    }
    assert.deepEqual(submitted,['A','B','C']);
    assert.deepEqual(memory.notebook.notes.map(n=>n.text),submitted);
    const replay={batchId:'C',index:1};
    assert.equal(noteReceipt(book,'8',replay).noteId,3);
    assert.equal(editNotebook(book,'8',replay,{tool:'append_note',text:'重复'}),book);
    pair.self.chat.game='read';
    assert.deepEqual(actionMenu(pair,session,memory,state),[{action:'end_speech'}]);
});

test('window request, failure and deadline limits remain effective after loading an older checkpoint',()=>{
    const permits=(count,failures,ms)=>canDispatch(restoreWindow('8',{window:'8',count,failures,toolBatches:{}},[]).budget(),ms);
    assert.equal(permits(9,2,10001),true);
    assert.equal(permits(10,0,60000),false);
    assert.equal(permits(3,3,60000),false);
    assert.equal(permits(3,0,10000),false);
});

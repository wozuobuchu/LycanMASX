import { noteBatch } from './fixtures.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { executeBatch, startBatch } from '../../src/ai/batch.ts';
import { checkpoint, restoreMemory, restoreWindow } from '../../src/ai/decision-recovery.ts';
import { GameMemory } from '../../src/ai/game-memory.ts';
import { WindowState } from '../../src/ai/seat-state.ts';
import { editNotebook, emptyNotebook, noteReceipt } from '../../src/storage/notebook.ts';
import { parseToolInput, toolInput } from '../../src/ai/tool-input.ts';

test('notes interleave with recall in source order and survive later failures, handoff and expiry',async()=>{
    const calls=['update_note','recall','end_speak','wait','append_note','pass','vote','speak','recall']
        .map((tool,index)=>({tool,index,id:String(index),batchId:'reply',args:{}}));
    const live=calls.map(c=>({action:c.tool}));
    for(const fault of ['none','expired','single','invalid_target','storage','length']){
        const applied=[];
        const batch=startBatch('1',structuredClone(calls),live);
        if(fault==='length')Object.assign(batch.remaining[0],{invalid:true,error:'最多 200 个码点'});
        const steps=await executeBatch(batch,()=>({window:'1',permissions:{live,passCompleted:false}}),async c=>{
            applied.push(c.index);
            if(c.tool==='vote' && fault==='expired')return {state:'expired',expiry:'deadline_passed',detail:''};
            if(c.tool==='vote' && fault==='single')return {state:'expired',detail:'deadline_passed'};
            if(c.tool==='vote' && fault==='invalid_target')return {state:'failed',detail:fault};
            if(c.index===0 && fault==='storage')return {state:'failed',detail:'笔记写入失败'};
            return {state:'success',detail:'ok'};
        },()=>{},async()=>{});
        assert.deepEqual(steps.map(s=>s.index),[0,1,4,8,7,6,5,3,2]);
        if(fault==='invalid_target'){
            assert.deepEqual(applied,[0,1,4,8,7,6]);
            assert.ok(steps.slice(6).every(s=>s.state==='skipped'));
        }else if(fault==='expired'){
            assert.deepEqual(applied,[0,1,4,8,7,6]);
            assert.ok(steps.slice(5).every(s=>s.state==='expired'));
        }else if(fault==='single'){
            assert.equal(steps[5].state,'expired');
            assert.ok(steps.slice(6).every(s=>s.state==='success'));
        }else if(fault==='none')assert.ok(steps.every(s=>s.state==='success'));
        else {
            assert.equal(steps[0].state,'failed');
            assert.ok(steps.slice(1).every(s=>s.state==='success'));
        }
    }
});

function writeNotes(seat,batch,archive,stream='A'){
    const work=seat.begin(batch,archive,'7',stream);
    return executeBatch(batch,()=>({window:null,closed:true,permissions:{live:[],passCompleted:false}}),
        work.write,()=>{},async()=>{});
}

function detachedNotes(batch){
    return {...batch,completed:batch.remaining.map(call=>({...call,state:'note_pending',detail:'笔记保存中'})),remaining:[]};
}

function noteArchive(){
    const books=new Map();
    return {
        async notebook(game,stream){return books.get(game+'/'+stream) ?? emptyNotebook();},
        async writeNote(game,stream,window,step,edit){
            const next=editNotebook(await this.notebook(game,stream),window,step,edit);
            books.set(game+'/'+stream,next);
            return next;
        },
    };
}

test('uint32 notebook IDs wrap to a usable zero and never rewind on delete',()=>{
    const zero=editNotebook({...emptyNotebook(),lastId:0xffffffff},'1',{batchId:'A',index:0},{tool:'append_note',text:'零'});
    assert.deepEqual(zero.notes,[{id:0,text:'零'}]);
    for(const tool of ['update_note','delete_note']){
        const edit=tool==='delete_note'?{tool,id:0}:{tool,id:0,text:'替换'};
        const args=tool==='delete_note'?{note_id:0}:{note_id:0,text:'替换'};
        assert.deepEqual(parseToolInput(toolInput({action:tool},zero.notes),args),{args});
        const step={batchId:'B',index:0};
        const saved=editNotebook(zero,'1',step,edit);
        assert.equal(editNotebook(saved,'1',step,edit),saved);
        assert.equal(noteReceipt(saved,'1',step).noteId,tool==='delete_note'?0:1);
        const next=editNotebook(saved,'2',step,{tool:'append_note',text:'新'});
        assert.equal(next.notes.at(-1).id,tool==='delete_note'?1:2);
    }
});

test('expired and invalid notes leave later calls runnable and record receipts only for successful writes',async()=>{
    const archive=noteArchive(), seat=new GameMemory('A').notebook;
    const write=batch=>writeNotes(seat,batch,archive);
    await seat.load(archive,'7','A');
    const menu=[];
    seat.offer(menu);
    assert.deepEqual(menu,[{action:'append_note'}]);
    await write(noteBatch('1','A',['append_note',{text:'第一条'}],['append_note',{text:'第二条'}]));
    const newer=noteBatch('3','B',['update_note',{note_id:1,text:'新判断'}]);
    const later=noteBatch('2','C',['delete_note',{note_id:1}],['update_note',{note_id:1,text:'旧判断'}],
        ['delete_note',{note_id:2}],['append_note',{text:'追加'}]);
    const [updated,late]=await Promise.all([write(newer),write(later)]);
    assert.deepEqual(late.map(s=>s.state),['expired','expired','success','success']);
    assert.deepEqual(seat.notes,[{id:3,text:'新判断'},{id:4,text:'追加'}]);
    assert.deepEqual(await write(newer),updated);
    assert.deepEqual(await write(later),late);
    const errors=await write(noteBatch('2','D',['update_note',{note_id:2,text:'过期'}],
        ['append_note',{text:'啊'.repeat(201)},'超长'],['append_note',{text:'继续'}]));
    assert.deepEqual(errors.map(s=>s.state),['expired','failed','success']);
    const saved=await archive.notebook('7','A');
    assert.deepEqual(saved.receipts['2'].map(r=>[r.batchId,r.index]),[['C',2],['C',3],['D',2]]);
    assert.equal(saved.receipts['3'].length,1);
    assert.deepEqual(seat.notes,[{id:3,text:'新判断'},{id:4,text:'追加'},{id:5,text:'继续'}]);
});

test('a notebook storage failure still allows later calls after a validation error',async()=>{
    const seat=new GameMemory('A').notebook;
    let attempts=0;
    const archive={async writeNote(){attempts++;throw new Error('offline');}};
    const steps=await writeNotes(seat,noteBatch('1','bad',['append_note',{},'invalid'],
        ['append_note',{text:'A'}],['append_note',{text:'B'}]),archive);
    assert.equal(attempts,2);
    assert.deepEqual(steps.map(step=>step.state),['failed','failed','failed']);
    assert.equal(seat.failed,true);
});

test('a full notebook can delete and append in one batch without reusing any ID',async()=>{
    const archive=noteArchive(), seat=new GameMemory('A').notebook;
    const write=batch=>writeNotes(seat,batch,archive);
    await write(noteBatch('1','A',...Array.from({length:16},(_,n)=>['append_note',{text:String(n)}])));
    const menu=[];
    seat.offer(menu);
    assert.deepEqual(menu.map(a=>a.action),['append_note','update_note','delete_note']);
    const edits=await write(noteBatch('1','B',['append_note',{text:'已满'}],['delete_note',{note_id:8}],['delete_note',{note_id:16}],
        ['append_note',{text:'甲'}],['append_note',{text:'乙'}]));
    assert.equal(edits[0].state,'failed');
    assert.deepEqual(edits.slice(1).map(step=>step.value.id),[8,16,17,18]);
    assert.equal(seat.notes.length,16);
    assert.equal(seat.notes[7].id,9);
    const offered=[];
    seat.offer(offered);
    assert.deepEqual(offered,menu);
    await write(noteBatch('2','C',...seat.notes.map(({id})=>['delete_note',{note_id:id}])));
    assert.deepEqual(seat.notes,[]);
    await write(noteBatch('2','D',['append_note',{text:'清空后'}]));
    assert.deepEqual(seat.notes,[{id:19,text:'清空后'}]);
});

test('rehosting restores queued writes in order and isolates a private stream switched mid-write',async()=>{
    const memory=new GameMemory('A'), state=new WindowState('2'), archive=noteArchive();
    const first=noteBatch('1','A',['append_note',{text:'早'}]), second=noteBatch('2','B',['append_note',{text:'晚'}]);
    memory.notebook.pending.push(detachedNotes(first),detachedNotes(second));
    state.attempts=5;
    state.history.base=1;
    state.history.rounds.set('B','incomplete');
    state.history.rounds.set('C','failed');
    const saved=JSON.parse(JSON.stringify(checkpoint(memory,state)));
    const restored=restoreMemory('A',saved), {pending}=restored.notebook;
    const same=restoreWindow('2',saved,pending), next=restoreWindow('3',saved,pending);
    assert.deepEqual([same.attempts,same.failures,next.attempts,next.failures],[5,2,0,0]);
    const held=Promise.withResolvers();
    const baseWrite=archive.writeNote.bind(archive);
    archive.writeNote=async(...args)=>{
        const result=await baseWrite(...args);
        if(args[1]==='A' && args[2]==='1')await held.promise;
        return result;
    };
    const writes=pending.map(batch=>restored.notebook.begin(batch,archive,'7','A').finish(batch.completed));
    const other=restoreMemory('B');
    await writeNotes(other.notebook,noteBatch('2','B',['append_note',{text:'另一席'}]),archive,'B');
    held.resolve();
    const [early,late]=await Promise.all(writes);
    assert.deepEqual(restored.notebook.notes,[{id:1,text:'早'},{id:2,text:'晚'}]);
    assert.deepEqual(other.notebook.notes,[{id:1,text:'另一席'}]);
    assert.equal(noteReceipt(await archive.notebook('7','A'),'2',{batchId:'B',index:0}).noteId,2);
    same.history.correct('B',late);
    same.history.correct('A',early);
    assert.equal(same.failures,1);
    assert.equal(next.failures,0);
});

test('restoring a pending write preserves interleaved results without repeating a confirmed game action',async()=>{
    const archive=noteArchive(), memory=new GameMemory('A'), state=new WindowState('2');
    const batch=noteBatch('2','B',['vote',{target:3}],['append_note',{text:'B1'}],['recall',{}],['append_note',{text:'B2'}]);
    const completed=batch.remaining.map((c,i)=>({...c,state:i%2===0?'note_pending':'success',detail:'ok'}));
    const pending={...batch,completed,remaining:[]};
    memory.notebook.pending.push(pending);
    await archive.writeNote('7','A','2',{batchId:'B',index:1},{tool:'append_note',text:'B1'});
    const saved=JSON.parse(JSON.stringify(checkpoint(memory,state)));
    const restored=restoreMemory('A',saved), [job]=restored.notebook.pending;
    const window=restoreWindow('2',saved,restored.notebook.pending);
    assert.equal(window.pendingBatch,undefined);
    const steps=await restored.notebook.begin(job,archive,'7','A').finish(job.completed);
    assert.deepEqual(steps.map(s=>[s.tool,s.index,s.value?.id]),[
        ['append_note',1,1],['recall',2,undefined],['append_note',3,2],['vote',0,undefined]]);
    assert.deepEqual(restored.notebook.notes,[{id:1,text:'B1'},{id:2,text:'B2'}]);
    assert.deepEqual(steps[3],completed[3]);
});

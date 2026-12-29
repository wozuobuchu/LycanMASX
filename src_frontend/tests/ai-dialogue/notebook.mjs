import assert from 'node:assert/strict';
import test from 'node:test';
import {gameServer,readGameWindow} from '../game-server.mjs';
import {openReleaseBrowser} from '../release-browser.mjs';
import {button,forwardSocket,openChat} from '../room-browser.mjs';
import {addSeat,addTemporarySeats,botRow,hostedRoom,mockDecisions,mockMove,tab,watchRoom} from '../hosted-room.mjs';
import {latestSpeech,forwardWithReceipts,waitForDecision,delay,move,raw,lastRecall,skipNight} from '../fixtures/ai-dialogue.mjs';

for(const localTool of ['recall','append_note']) test('a new speaker acts before an old '+localTool+' finishes and a lost handoff keeps its inferred receipt',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.evaluate(tool=>{
        window.heldReads=[];
        window.recordedBatches=[];
        const method=tool==='recall'?'getAll':'put';
        const store=tool==='recall'?'events':'notebooks';
        const read=IDBObjectStore.prototype[method];
        IDBObjectStore.prototype[method]=function(...args){
            const request=read.apply(this,args);
            if(window.holdRead && this.name===store && (tool==='recall'?args.length===1:args[0].notes.some(n=>n.text==='旧窗口已返回的笔记')))
                request.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    window.heldReads.push(request);
                },{once:true});
            return request;
        };
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
            if(this.name==='decisions' && value.steps)
                window.recordedBatches.push({window:value.window,seat:value.seat,steps:value.steps,outcome:value.outcome});
            return put.call(this,value,...args);
        };
    },localTool);
    const seats=new Map(), writes=[], pending=new Map(), accepted=[], release=Promise.withResolvers();
    let firstWindow, speaker, next, nextView, nextWindow, lost=false;
    t.after(()=>release.resolve());
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(!m.data?.game_id)return;
        const action={seat:seats.get(route),...m.data};
        writes.push(action);pending.set(route,{id:m.request_id,action});
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)seats.set(route,m.current_game.seat);
        const sent=pending.get(route);
        if(m.ok && sent?.id===m.request_id){
            accepted.push(sent.action);
            if(!lost && sent.action.window_id===firstWindow && sent.action.action==='end_speech'){
                lost=true;
                route.send(JSON.stringify({...m,ok:false,error:'timeout'}));return false;
            }
        }
        if(firstWindow && m.event==='room_snapshot' && m.window_id!==firstWindow && m.current_game?.speaker===next)
            nextWindow=m.window_id;
        if(nextWindow && m.window_id===nextWindow && seats.get(route)===next && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:15000}));return false;
        }
    });
    await mockDecisions(context,async v=>{
        const seat=v.private.seat;
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:seat<3}};
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        if(!firstWindow){
            firstWindow=v.clock.window;speaker=v.public.speaker;next=v.public.speech.next;
        }
        if(v.clock.window===firstWindow){
            if(seat===next){
                await host.evaluate(()=>{window.holdRead=true;});
                return localTool==='recall'?[{tool:'recall',args:{query:'警选'}},{tool:'sheriff_candidacy',args:{standing:false}}]:
                    [{tool:'append_note',args:{text:'旧窗口已返回的笔记'}},{tool:'wait',args:{}}];
            }
            if(seat===speaker){
                if(!latestSpeech(v))return {tool:'speak',args:{text:'下一位准备发言。'}};
                await release.promise;return {tool:'end_speak',args:{}};
            }
        } else if(seat===next && v.public.speaker===next){
            nextView=v;
            return [{tool:'speak',args:{text:'轮到我了。'}},{tool:'end_speak',args:{}}];
        }
        return mockMove(v);
    });
    await addTemporarySeats(host,6,n=>'offline-read-handoff-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>window.heldReads.length>0);
    release.resolve();
    for(let i=0;i<100 && !accepted.some(a=>a.window_id===nextWindow && a.action==='end_speech');i++)await delay(40);
    assert.ok(nextView && nextView.clock.remainingMs<=5000 && !nextView.recallPage);
    assert.deepEqual(accepted.filter(a=>a.window_id===nextWindow && a.seat===next).map(a=>a.action),['game_chat','end_speech']);
    await host.evaluate(()=>{
        window.holdRead=false;
        for(const request of window.heldReads)request.dispatchEvent(new Event('success'));
    });
    assert.ok(lost);
    await host.waitForFunction(([win,tool])=>[tool,'end_speak'].every(name=>
        window.recordedBatches.some(b=>b.window===win && b.steps.some(s=>s.tool===name && s.state!=='note_pending'))),[firstWindow,localTool]);
    const batches=await host.evaluate(win=>window.recordedBatches.filter(b=>b.window===win),firstWindow);
    const handoff=batches.flatMap(b=>b.steps).find(s=>s.tool==='end_speak');
    assert.equal(handoff.state,'speech_ended');assert.match(handoff.detail,/交棒结果未确认/);
    assert.equal(batches.find(b=>b.steps.some(s=>s.tool==='end_speak')).outcome,handoff.detail);
    const interrupted=batches.findLast(b=>b.seat===next && b.steps.some(s=>s.tool===localTool));
    assert.deepEqual(interrupted.steps.map(s=>s.state),localTool==='recall'?['expired','expired']:['success','expired']);
    if(localTool==='append_note'){
        assert.equal(nextView.noteStatus,'保存中');
        assert.ok(!nextView.options.some(a=>a.tool.endsWith('_note')));
        const books=await host.evaluate(async()=>{
            const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
            try {return await new Promise(ok=>{const r=db.transaction('notebooks').objectStore('notebooks').getAll();r.onsuccess=()=>ok(r.result);});}
            finally {db.close();}
        });
        assert.equal(books.flatMap(book=>book.notes).filter(note=>note.text==='旧窗口已返回的笔记').length,1);
    }
    assert.ok(!writes.some(a=>a.window_id===firstWindow && a.seat===next && a.action==='sheriff_candidacy'));
});

test('late voters submit their ballot even when notes are ready or a notebook receipt is delayed',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const marker='投票后记录判断';
    await host.evaluate(marker=>{
        const prepared=new WeakMap(), send=Worker.prototype.postMessage;
        window.ballotPermits=[];
        window.heldBallots={};
        window.ballotDeadlines={};
        Worker.prototype.postMessage=function(message,...args){
            if(message.kind==='decision'){
                const v=JSON.parse(message.observation);
                if(v.clock.phase==='sheriff_vote' && [2,4,5].includes(v.private.seat))prepared.set(this,v);
            }
            const v=prepared.get(this);
            if(v && message.calibration)window.ballotDeadlines[v.private.seat]=message.deadline;
            if(v && message.dispatch){
                const seat=v.private.seat, count=9-v.clock.requestsRemaining;
                window.ballotPermits.push([seat,count]);
                if(!(seat in window.heldBallots) && (seat!==5 || count===1) && v.options.some(a=>a.tool==='append_note')){
                    window.heldBallots[seat]=()=>send.call(this,message,...args);
                    return;
                }
            }
            return send.call(this,message,...args);
        };
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
            const request=put.call(this,value,...args);
            if(this.name==='notebooks' && value.notes.length===1 && [marker,'先核对票型'].includes(value.notes[0].text)){
                request.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    const release=()=>request.dispatchEvent(new Event('success'));
                    if(value.notes[0].text===marker)window.releaseNoteReceipt=release;
                    else window.releaseFallbackNote=release;
                },{once:true});
            }
            return request;
        };
    },marker);
    const hands=new Map(), short=new Set();
    let voteWindow;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && m.current_game)hands.set(seat,{route,hand:m});
        if(m.event==='room_snapshot' && m.current_game?.phase==='sheriff_vote')voteWindow=m.window_id;
        if(voteWindow && voteWindow===m.window_id && short.has(seat) && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:seat===5?14400:17200}));return false;
        }
    });
    function shorten(seat){
        short.add(seat);
        const {route,hand}=hands.get(seat);
        route.send(JSON.stringify({...hand,event:'calibration',remaining_ms:seat===5?14400:17200}));
    }
    const views=new Map();
    await mockDecisions(context,async v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<2}};
        const seat=v.private.seat, vote=v.options.find(a=>a.tool==='vote');
        if(v.clock.phase!=='sheriff_vote' || !vote)return skipNight(v) ?? mockMove(v);
        const prompts=views.get(seat) ?? [];prompts.push(v);views.set(seat,prompts);
        const ballot=move(vote,{target:vote.candidates[0]});
        if(seat===2)return [{tool:'append_note',args:{text:'🐺'.repeat(201)}},ballot,{tool:'append_note',args:{text:'参数错误后仍保存'}}];
        if(seat===3)return [ballot,{tool:'append_note',args:{text:marker}},{tool:'append_note',args:{text:'待核对时的第二条笔记'}}];
        if(seat===5 && prompts.length===1)return {tool:'append_note',args:{text:'保留下一次投票'}};
        if(seat===5)return [{tool:'update_note',args:{note_id:v.notes[0].id,text:'投票已完成'}},ballot];
        if(seat===4 && prompts.length===1)return {tool:'append_note',args:{text:'先核对票型'}};
        return ballot;
    });
    await addTemporarySeats(host,6,n=>'offline-ballot-note-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>!!window.releaseNoteReceipt && Object.keys(window.heldBallots).length===3);
    for(const seat of [2,3,4,5])shorten(seat);
    // The final seconds of inference must keep the original Worker and its full menu.
    // Wait for each dispatch's actual calibration. Animation frames cannot acknowledge socket delivery.
    const limits={2:7200,4:7200,5:4400};
    await host.waitForFunction(limits=>{
        const now=performance.timeOrigin+performance.now();
        return Object.entries(limits).every(([seat,limit])=>window.ballotDeadlines[seat]-now<=limit);
    },limits,{timeout:3000});
    const remaining=await host.evaluate(seats=>{
        const now=performance.timeOrigin+performance.now();
        const times=seats.map(seat=>window.ballotDeadlines[seat]-now);
        Object.values(window.heldBallots).forEach(release=>release());
        return times;
    },Object.keys(limits));
    assert.ok(Object.values(limits).every((limit,i)=>remaining[i]>0 && remaining[i]<=limit),JSON.stringify(remaining));
    await host.waitForFunction(()=>!!window.releaseFallbackNote);
    const voted=seat=>accepted.filter(a=>a.window_id===voteWindow && a.seat===seat && a.action==='vote');
    for(let i=0;i<120 && ![2,3,4,5].every(seat=>voted(seat).length);i++)await delay(40);
    for(const seat of [2,3,4,5])assert.equal(voted(seat).length,1);
    const permits=await host.evaluate(()=>window.ballotPermits);
    assert.deepEqual(permits.filter(([n])=>n===2),[[2,0]]);
    assert.deepEqual(permits.filter(([n])=>n===4),[[4,0],[4,1]]);
    assert.deepEqual(permits.filter(([n])=>n===5),[[5,0],[5,1]]);
    assert.equal(views.get(2).length,1);
    assert.equal(views.get(4).length,2);
    assert.equal(voted(4)[0].target,views.get(4)[1].public.vote.candidates[0]);
    assert.equal(views.get(5).length,2);
    for(const seat of [4,5]){
        const [first,next]=views.get(seat);
        assert.match(first.task,/建议在 10 秒内决定.*不要回查，立即调用 vote/);
        assert.match(next.task,/不要回查，立即调用 vote.*上一批只操作了笔记/);
        assert.doesNotMatch(next.task,/建议在|一次查齐/);
    }
    for(const v of [views.get(2)[0],views.get(4)[0],views.get(5)[1]]){
        assert.equal(v.noteStatus,'就绪');
        assert.ok(v.clock.remainingMs>10000);
        assert.deepEqual(v.options.map(a=>a.tool),v.private.seat===5?
            ['vote','append_note','update_note','delete_note','recall','set_speech_direction']:
            ['vote','append_note','recall','set_speech_direction']);
    }
    const failed=await waitForDecision(host,{window:voteWindow,seat:2,tool:'append_note',state:'failed'});
    assert.equal(failed.outcome,'已受理');
    assert.deepEqual(failed.steps.map(s=>s.state),['failed','success','success']);
    assert.equal(failed.steps[1].value.id,1);
    assert.equal(failed.failures,0);
    const updated=await waitForDecision(host,{window:voteWindow,seat:5,tool:'update_note',state:'success'});
    assert.deepEqual(updated.steps.map(s=>s.tool),['update_note','vote']);
    assert.equal(updated.outcome,'已受理');
    const continued=await waitForDecision(host,{window:voteWindow,seat:4,tool:'vote',state:'success'});
    assert.equal(continued.requestPurpose,'reserved');
    await host.evaluate(()=>{window.releaseNoteReceipt();window.releaseFallbackNote();});
    await waitForDecision(host,{window:voteWindow,seat:4,tool:'append_note',state:'success'});
    const state=await host.waitForFunction(async marker=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        try {
            const rows=async name=>new Promise(ok=>{const r=db.transaction(name).objectStore(name).getAll();r.onsuccess=()=>ok(r.result);});
            const batch=(await rows('decisions')).find(e=>e.steps?.some(s=>s.args.text===marker));
            if(batch?.steps[0].state==='success')return {steps:batch.steps.map(s=>[s.tool,s.state]),
                noteId:batch.steps[0].value.id,notes:(await rows('notebooks')).flatMap(b=>b.notes)};
        } finally {db.close();}
    },marker);
    const saved=await state.jsonValue();
    assert.deepEqual(saved.steps,[['append_note','success'],['append_note','success'],['vote','success']]);
    assert.equal(saved.notes.find(n=>n.text===marker).id,saved.noteId);
    assert.deepEqual(saved.notes.map(n=>n.text).sort(),[marker,'待核对时的第二条笔记','先核对票型','投票已完成','参数错误后仍保存'].sort());
    await state.dispose();
});

test('a voter retries with delivered history before a slow archive read can consume the dispatch budget',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.evaluate(()=>{
        const getAll=IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll=function(...args){
            if(this.name==='events' && args.length===1 && window.archiveFault==='fail'){
                window.archiveFault=null;
                throw new DOMException('Read failed');
            }
            const request=getAll.apply(this,args);
            if(this.name==='events' && args.length===1 && window.archiveFault==='hold'){
                window.archiveFault=null;
                request.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    window.releaseHistory=()=>request.dispatchEvent(new Event('success'));
                },{once:true});
            }
            return request;
        };
    });
    let socket, hand, windowId, end;
    const views=[];
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===3){socket=route;hand=m;}
        if(end && route===socket && m.window_id===windowId && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:Math.max(0,end-Date.now())}));return false;
        }
    });
    await mockDecisions(context,async(v,route)=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<2}};
        if(v.private.seat!==3 || v.clock.phase!=='sheriff_vote')return skipNight(v) ?? mockMove(v);
        views.push(v);windowId=v.clock.window;
        if(views.length===1){
            await host.evaluate(()=>{window.archiveFault='fail';});
            return {tool:'recall',args:{query:'警选'}};
        }
        if(views.length===2){
            await host.evaluate(()=>{window.archiveFault='hold';});
            await route.fulfill({status:503,json:{error:{message:'retry this ballot'}}});return;
        }
        return {tool:'vote',args:{target:0}};
    });
    await addTemporarySeats(host,6,n=>'offline-history-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>!!window.releaseHistory);
    end=Date.now()+12000;
    socket.send(JSON.stringify({...hand,event:'calibration',remaining_ms:12000}));
    const votes=()=>accepted.filter(a=>a.seat===3 && a.window_id===windowId && a.action==='vote');
    for(let i=0;i<100 && !votes().length;i++)await delay(40);
    assert.deepEqual(votes().map(a=>a.target),[0]);
    assert.equal(views.length,3);
    assert.ok(views[2].clock.remainingMs>0 && views[2].clock.remainingMs<=2000);
    assert.ok(views[2].historyGap && raw(views[2]).length);
    await host.evaluate(()=>window.releaseHistory());
});

for(const [mode,tool] of [['through an interrupted archive write','append_note'],['while verifying the note on a short clock','append_note'],
    ['after editing','update_note'],['after deleting','delete_note']])
test('rehosting after the notebook transaction commits resumes the original signup exactly once '+mode,{timeout:60000},async t=>{
    const short=mode.startsWith('while');
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let windowId,calls=0;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(m.event==='room_snapshot' && m.current_game?.phase==='sheriff_signup')windowId=m.window_id;
        if(short && windowId && m.window_id===windowId && ['calibration','room_snapshot'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:17000}));return false;
        }
    });
    const text='报名前记下的判断';
    await host.evaluate(({text,tool})=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(book,...args){
            const req=put.call(this,book,...args);
            if(this.name==='notebooks' && (tool==='delete_note' ? !book.notes.length : book.notes.some(n=>n.text===text))){
                req.addEventListener('success',e=>e.stopImmediatePropagation(),{once:true});
                this.transaction.addEventListener('complete',()=>window.committedNote=book);
            }
            return req;
        };
    },{text,tool});
    await mockDecisions(context,v=>{
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==0)return;
        calls++;windowId=v.clock.window;
        if(!short && calls===1)return [{tool:'recall',args:{query:'本局没有这段话'}},{tool:'append_note',args:{text:'第一批判断'}}];
        if(!short)return [{tool:'recall',args:{query:'public#1'}},
            {tool,args:tool==='append_note'?{text}:tool==='delete_note'?{note_id:1}:{note_id:1,text}},
            {tool:'recall',args:{query:'窗口'+windowId}},{tool:'append_note',args:{text:'第二批续写'}},
            {tool:'sheriff_candidacy',args:{standing:true}}];
        return [{tool:'sheriff_candidacy',args:{standing:true}},{tool:'append_note',args:{text}},
            {tool:'append_note',args:{text:'超'.repeat(201)}}];
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-committed-note-'+n,{remember:n===0});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const book=await (await host.waitForFunction(()=>window.committedNote)).jsonValue();
    const receipts=book.receipts[windowId];
    assert.equal(new Set(receipts.map(step=>step.batchId)).size,short?1:2);
    const savedKey=await host.waitForFunction(({batchId,short})=>Object.entries(sessionStorage)
        .filter(([key])=>key.startsWith('lycan:host:requests:'))
        .map(([,value])=>JSON.parse(value))
        .flatMap(saved=>short?saved.pendingNotes:[saved.pendingBatch])
        .find(batch=>batch?.decisionKey?.[1]===batchId)?.decisionKey,{batchId:receipts.at(-1).batchId,short});
    const decisionKey=await savedKey.jsonValue();
    await savedKey.dispose();
    assert.ok(decisionKey);
    await host.reload();await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    const interrupt=mode.startsWith('through');
    await host.evaluate(({short,interrupt})=>{
        const proto=IDBObjectStore.prototype,get=proto.get,put=proto.put;
        window.heldNoteReads=[];
        proto.get=function(...args){
            const req=get.apply(this,args);
            if(short && this.name==='notebooks')req.addEventListener('success',e=>{
                e.stopImmediatePropagation();window.heldNoteReads.push(req);
            },{once:true});
            return req;
        };
        proto.put=function(value,...args){
            const req=put.call(this,value,...args);
            if(interrupt && this.name==='decisions' && value.kind==='restored' && value.steps?.some(s=>s.tool==='append_note')){
                this.transaction.abort();
                window.archiveInterrupted=true;
            }
            return req;
        };
    },{short,interrupt});
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,0).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    const match={window:windowId,seat:0,kind:short?undefined:'restored',tool};
    if(short){
        await host.waitForFunction(()=>window.heldNoteReads.length>=2);
        assert.equal(accepted.filter(a=>a.seat===0 && a.action==='sheriff_candidacy').length,1);
        await host.evaluate(()=>window.heldNoteReads.forEach(req=>req.dispatchEvent(new Event('success'))));
    }else if(interrupt){
        await host.waitForFunction(()=>window.archiveInterrupted);
        await button(host,'关闭侧栏').click();
        await host.reload();await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
        await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
        await botRow(host,0).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    }
    const recorded=await waitForDecision(host,{...match,state:'success'});
    const {steps,failures}=recorded;
    assert.deepEqual(recorded.decisionKey.slice(-2),decisionKey);
    assert.equal(recorded.copies,1);
    assert.deepEqual(steps.map(s=>s.tool),short?['append_note','append_note','sheriff_candidacy']:
        ['recall',tool,'recall','append_note','sheriff_candidacy']);
    assert.deepEqual(steps.map(s=>s.state),short?['success','failed','success']:Array(5).fill('success'));
    if(short){
        assert.equal(failures,0);
        const budget=await host.evaluate(win=>Object.entries(sessionStorage).filter(([k])=>k.startsWith('lycan:host:requests:'))
            .map(([,v])=>JSON.parse(v)).find(v=>v.window===win && v.signupConfirmed),windowId);
        assert.equal(budget.failures,0);
        assert.deepEqual(budget.pendingNotes,[]);
    }
    const committed=steps.find(s=>s.tool===tool);
    assert.deepEqual(receipts.at(-1),{batchId:committed.batchId,index:committed.index,noteId:committed.value.id});
    if(!short)assert.equal(steps[3].value.id,tool==='delete_note'?2:3,'the second batch can resume and append one new note after rehosting');
    assert.equal(accepted.filter(a=>a.seat===0 && a.action==='sheriff_candidacy').length,1);
    assert.equal(calls,short?1:2);
});

test('a rehosted voter continues the same recall page and casts its ballot',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{sheriff:true});
    const accepted=await forwardWithReceipts(host,server.url,()=>{});
    const query='核对翻页', firstPage=Promise.withResolvers(), restored=[], views=[];
    let rehosting=false;
    await mockDecisions(context,v=>{
        if(v.clock.phase==='night_actions')return; // Advance each night window from the fixture.
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<=2}};
        if(v.clock.phase==='sheriff_speech')return {tool:v.public.speaker===v.private.seat?'end_speak':'wait',args:{}};
        if(v.private.seat!==3 || v.clock.phase!=='sheriff_vote')return mockMove(v);
        if(!rehosting){
            views.push(v);
            if(!v.recallPage)return [
                ...['不存在的记录', '警选', query].map(query=>({tool:'recall',args:{query}})),
                ...['第一页','投票依据','待确认'].map(text=>({tool:'append_note',args:{text}})),
            ];
            // An intervening batch replaces the recall receipt before the page reloads.
            if(v.feedback.steps[0].tool==='recall')return [
                {tool:'update_note',args:{note_id:v.notes[0].id,text:'已核对第一页'}},
                {tool:'delete_note',args:{note_id:v.notes[0].id}},
                {tool:'append_note',args:{text:'继续查更早记录'}},
                {tool:'update_note',args:{note_id:v.notes[1].id,text:'保留投票依据'}},
                {tool:'delete_note',args:{note_id:v.notes[2].id}},
            ];
            firstPage.resolve(v);return;
        }
        restored.push(v);
        return restored.length===1 ? {tool:'recall',args:{query:'更早'}} : {tool:'vote',args:{target:0}};
    });
    for(let n=1;n<6;n++)await addSeat(host,n,'deepseek','offline-pages-'+n,{remember:n===3});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const phase=host.locator('.live-phase');
    await phase.waitFor();
    for(;;){
        const view=await readGameWindow(host);
        if(view?.phase!=='night_actions')break;
        await server.advance(view);
        await host.waitForFunction(win=>document.querySelector('.live-phase')?.dataset.window!==win,view.window);
    }
    await host.locator('.turn-card[data-action="sheriff_candidacy"] [data-accept]').click();
    await host.locator('.turn-card[data-action="end_speech"] [data-accept]').click();
    await openChat(host);
    for(let n=0;n<30;n++){
        const line=query+' '+n;
        await host.getByLabel('发言内容').fill(line);
        await button(host,'发送发言').click();
        await host.locator('.chat-history').getByText(line,{exact:true}).waitFor();
    }
    await button(host,'收起聊天').click();
    await button(host,'结束发言').click();
    const first=await firstPage.promise;
    assert.equal(views.length,3);
    assert.ok(views.every(v=>['recall','append_note'].every(tool=>v.options.some(a=>a.tool===tool))));
    assert.ok(views[1].feedback.steps.length===6 && views[1].feedback.steps.every(s=>s.state==='success'));
    assert.deepEqual(views[1].feedback.steps[0].value.entries,[],'an empty lookup still executed');
    assert.equal('recalled' in views[1],false);
    assert.deepEqual(lastRecall(views[1]).entries,first.recalled,'a later note batch must not lose the current page');
    assert.deepEqual(first.notes,[{id:4,text:'已核对第一页'},{id:6,text:'保留投票依据'},{id:5,text:'继续查更早记录'}]);
    assert.deepEqual(first.feedback.steps.map(s=>s.state),['success','expired','success','success','success']);
    assert.deepEqual(first.feedback.steps.map(s=>s.value?.id),[4,undefined,5,6,3]);
    assert.ok(first.options.some(a=>a.tool==='update_note'));
    assert.ok(first.recallPage.hasEarlier);
    assert.equal(first.recalled.length,24);
    rehosting=true;await host.reload();
    await host.locator('.live-phase[data-window="'+first.clock.window+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,3).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    const votes=()=>accepted.filter(a=>a.seat===3 && a.window_id===first.clock.window && a.action==='vote');
    for(let i=0;i<160 && !votes().length;i++)await delay(40);
    assert.deepEqual(votes().map(a=>a.target),[0]);
    assert.equal(restored.length,2);
    assert.deepEqual(restored[0].notes,first.notes);
    assert.deepEqual(restored[0].recallPage,first.recallPage);
    assert.deepEqual(restored[0].recalled,first.recalled);
    assert.deepEqual(restored[0].feedback.steps.map(s=>s.tool),['update_note','delete_note','append_note','update_note','delete_note']);
    assert.ok(restored.every(v=>['recall','append_note','vote'].every(tool=>v.options.some(a=>a.tool===tool))));
    assert.equal(restored[1].feedback.steps[0].state,'success');
    assert.equal(restored[1].recallPage.hasEarlier,false);
    assert.equal('recalled' in restored[1],false);
    assert.deepEqual(lastRecall(restored[1]).entries.map(r=>r.event.text),Array.from({length:6},(_,i)=>query+' '+i));
});

test('a speaker recalls live evidence and hands over while the previous window is still being archived',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.evaluate(()=>{
        window.heldDeclarations=new Map();
        const put=IDBObjectStore.prototype.put, read=IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.put=function(value,...args){
            const request=put.call(this,value,...args);
            if(this.name==='decisions' && value.input && value.steps?.some(s=>s.tool==='sheriff_candidacy' && s.state==='success' && s.commandId!==undefined)){
                const v=JSON.parse(value.input);
                if(v.clock.phase==='sheriff_signup')request.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    window.heldDeclarations.set(v.private.seat,{at:performance.now(),request});
                },{once:true});
            }
            return request;
        };
        IDBObjectStore.prototype.getAll=function(...args){
            if(window.failRecall && this.name==='events' && args.length===1)throw new DOMException('Archive unavailable');
            return read.apply(this,args);
        };
    });
    let speaker, window, event, followup;
    await mockDecisions(context,async v=>{
        if(v.clock.phase!=='sheriff_speech' || v.private.seat!==v.public.speaker)return skipNight(v) ?? mockMove(v);
        if(!window){
            speaker=v.private.seat;window=v.clock.window;
            event=v.history.find(h=>h.source==='public').recent.at(-1);
            await host.evaluate(()=>{globalThis.failRecall=true;});
            assert.ok(!v.options.some(a=>a.tool==='wait'));
            return [{tool:'recall',args:{query:'public#'+event.seq}},{tool:'speak',args:{text:'我已核对公开记录。'}}];
        }
        if(v.clock.window===window){
            followup=v;
            return {tool:'end_speak',args:{}};
        }
        return mockMove(v);
    });
    await addTemporarySeats(host,6,n=>'offline-storage-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const writes=()=>trace.accepted.filter(a=>a.seat===speaker && a.window_id===window);
    for(let i=0;i<300 && !writes().some(a=>a.action==='end_speech');i++)await delay(50);
    assert.deepEqual(writes().map(a=>a.action),['game_chat','end_speech']);
    assert.ok(followup.historyGap);
    assert.equal(lastRecall(followup).entries[0].event.seq,event.seq);
    assert.deepEqual(followup.feedback.steps.map(s=>[s.tool,s.state]),[['recall','success'],['speak','success']]);
    assert.equal(followup.feedback.steps[0].value.gap,true);
    const heldMs=await host.evaluate(seat=>{
        const held=globalThis.heldDeclarations;
        const elapsed=performance.now()-held.get(seat).at;
        for(const {request} of held.values())request.dispatchEvent(new Event('success'));
        return elapsed;
    },speaker);
    assert.ok(heldMs<8000,'the handoff completed before the archive timeout');
});

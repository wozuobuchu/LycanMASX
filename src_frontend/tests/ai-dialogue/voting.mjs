import assert from 'node:assert/strict';
import test from 'node:test';
import {SUBMISSION_MS} from '../../src/ai/budget.ts';
import {gameServer,readGameWindow} from '../game-server.mjs';
import {openReleaseBrowser} from '../release-browser.mjs';
import {button} from '../room-browser.mjs';
import {addSeat,addTemporarySeats,botRow,openSeat,hostedRoom,mockDecisions,mockMove,tab} from '../hosted-room.mjs';
import {forwardWithReceipts,holdNoteReceipt,seatCheckpoint,waitForDecision,delay,skipNight} from '../fixtures/ai-dialogue.mjs';

// Timing updates can supersede the private snapshot before or after the simulated deadline is set.
function seatClock(seat){
    let socket,hand,latest,limit;
    return {
        get socket(){return socket;},
        get user(){return hand.user_id;},
        receive(m,route,n){
            if(n!==seat)return;
            if(m.event==='private_snapshot'){socket=route;hand=m;}
            if(!['calibration','room_snapshot'].includes(m.event))return;
            latest=m;
            if(limit && route===socket && m.window_id===limit.window){
                route.send(JSON.stringify({...m,remaining_ms:Math.max(0,limit.end-Date.now())}));
                return false;
            }
        },
        shorten(ms=7000){
            limit={window:hand.window_id,end:Date.now()+ms};
            const version=latest?.window_id===hand.window_id && BigInt(latest.version)>BigInt(hand.version) ? latest.version : hand.version;
            socket.send(JSON.stringify({...hand,event:'calibration',version,remaining_ms:ms}));
        },
        restore(){limit=undefined;},
    };
}

for(const {timing,lateChange,pendingVote,onTime,slowDispatch} of [
    {timing:'with time for a replacement',onTime:true},
    {timing:'Worker startup crosses the retry cutoff'},
    {timing:'the final Worker dispatch message crosses the cutoff',slowDispatch:true},
    {timing:'the candidate leaves after the cutoff',lateChange:true},
    {timing:'the original ballot is awaiting its receipt',lateChange:true,pendingVote:true},
]) test('a changed ballot obeys the dispatch cutoff '+timing,{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const first=Promise.withResolvers(), release=Promise.withResolvers(), changed=Promise.withResolvers(), prompts=[];
    t.after(()=>release.resolve());
    const clock=seatClock(3);
    let windowId;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===3){
            if(m.window_id===windowId && m.actions.some(a=>a.action==='vote' && !a.candidates.includes(2)))changed.resolve();
        }
        return clock.receive(m,route,seat);
    },(m,route)=>{
        if(pendingVote && route===clock.socket && m.data?.action==='vote' && m.data.target===2){first.resolve();return false;}
    });
    await host.evaluate(slowDispatch=>{
        const send=Worker.prototype.postMessage;
        let replacement;
        Worker.prototype.postMessage=function(message,...args){
            if(message.dispatch && this===replacement && slowDispatch){
                window.releaseLateDispatch=()=>send.call(this,message,...args);
                window.dispatchBy=message.deadline;
                return;
            }
            if(message.kind==='decision' && !window.releaseReplacement){
                const v=JSON.parse(message.observation);
                if(v.private.seat===3 && v.clock.phase==='sheriff_vote' && !v.public.vote.candidates.includes(2)){
                    replacement=this;
                    window.releaseReplacement=()=>send.call(this,message,...args);
                    return;
                }
            }
            return send.call(this,message,...args);
        };
    },!!slowDispatch);
    if(onTime)await host.evaluate(()=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
            const req=put.call(this,value,...args);
            if(this.name==='notebooks' && value.notes.some(n=>n.text==='原票判断')){
                req.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    window.releaseOriginalNote=()=>req.dispatchEvent(new Event('success'));
                },{once:true});
            }
            return req;
        };
    });
    await mockDecisions(context,async v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.private.seat===3 && v.clock.phase==='sheriff_vote'){
            prompts.push(v);
            if(prompts.length===1){
                windowId=v.clock.window;
                if(!pendingVote){first.resolve();await release.promise;}
                if(onTime)return [{tool:'vote',args:{target:2}},{tool:'append_note',args:{text:'原票判断'}}];
                return {tool:'vote',args:{target:2}};
            }
            return {tool:'vote',args:{target:0}};
        }
        return skipNight(v) ?? mockMove(v);
    });
    await addTemporarySeats(host,6,n=>'offline-ballot-replace-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await first.promise;
    async function shorten(ms){
        clock.shorten(ms);
        await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    }
    if(lateChange)await shorten();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await openSeat(host,2);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    await changed.promise;
    await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    if(onTime)await shorten(22000);
    release.resolve();
    if(!lateChange){
        await host.waitForFunction(()=>!!window.releaseReplacement,undefined,{timeout:5000});
        // Delay only the final grant, leaving the Worker two seconds to prepare it before cutoff.
        if(!onTime)await shorten(slowDispatch?SUBMISSION_MS+2000:9000);
        await host.evaluate(()=>window.releaseReplacement());
        if(slowDispatch){
            await host.waitForFunction(()=>window.releaseLateDispatch && performance.timeOrigin+performance.now()>=window.dispatchBy);
            await host.evaluate(()=>window.releaseLateDispatch());
            await host.waitForFunction(({win,user})=>Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:requests:') &&
                JSON.parse(k.slice('lycan:host:requests:'.length))[2]===user).map(k=>JSON.parse(sessionStorage[k]))
                .some(s=>s.window===win && s.count===1),{win:windowId,user:clock.user});
        }
    }
    const votes=()=>accepted.filter(a=>a.seat===3 && a.window_id===windowId && a.action==='vote');
    if(onTime){
        for(let i=0;i<100 && !votes().length;i++)await delay(40);
        assert.deepEqual(votes().map(a=>a.target),[0]);
        assert.ok(!prompts[1].public.vote.candidates.includes(2) && prompts[1].clock.remainingMs>10000);
        const recorded=await waitForDecision(host,{window:windowId,seat:3,tool:'vote',state:'success'});
        assert.equal(recorded.requestPurpose,'replacement');
        assert.equal(prompts[1].noteStatus,'保存中');
        await host.evaluate(()=>window.releaseOriginalNote());
        const original=await waitForDecision(host,{window:windowId,seat:3,tool:'append_note',state:'success'});
        assert.deepEqual(original.steps.map(s=>s.state),['success','expired']);
    } else if(pendingVote){
        const feedback=await host.waitForFunction(win=>Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:batch:'))
            .map(k=>JSON.parse(sessionStorage[k])).find(f=>f.window===win && f.steps?.some(s=>s.tool==='vote' && s.args.target===2 &&
                ['unconfirmed','failed'].includes(s.state))),windowId).then(handle=>handle.jsonValue());
        assert.match(feedback.steps[0].nextAction,/目标 2 号已失效/);
        assert.equal(await host.evaluate(()=>!!window.releaseReplacement),false);
    }
    if(lateChange && !pendingVote){
        const timedOut=await waitForDecision(host,{window:windowId,seat:3,outcome:'请求超时'});
        assert.equal(timedOut.result.reason,'timeout');
        assert.equal(await host.evaluate(()=>!!window.releaseReplacement),false);
    }
    assert.deepEqual(votes().map(a=>a.target),onTime?[0]:[]);
    assert.equal(prompts.length,onTime?2:1);
    assert.ok(prompts[0].public.vote.candidates.includes(2));
});

for(const purpose of ['first','reserved']) test('a voter retains its '+purpose+' unpaid request when candidates change with seven seconds left for inference',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let windowId, socket, shorten=false;
    const changed=Promise.withResolvers(), prompts=[];
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && seat===3)socket=route;
        if(!shorten || route!==socket || m.window_id!==windowId)return;
        if(['calibration','room_snapshot'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:17000}));return false;
        }
        if(m.actions?.some(a=>a.action==='vote' && !a.candidates.includes(2)))changed.resolve();
    });
    await host.evaluate(reserved=>{
        const send=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(!window.unpaidVoteWindow && message.kind==='decision'){
                const v=JSON.parse(message.observation);
                if(v.clock.phase==='sheriff_vote' && v.private.seat===3 &&
                    (!reserved || v.feedback?.steps?.some(s=>s.tool==='append_note' && s.state==='success'))){
                    window.unpaidVoteWindow=v.clock.window;
                    return;
                }
            }
            return send.call(this,message,...args);
        };
    },purpose==='reserved');
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.clock.phase==='sheriff_vote' && v.private.seat===3){
            prompts.push(v);
            if(purpose==='reserved' && prompts.length===1)return {tool:'append_note',args:{text:'核对警上候选人'}};
            if(purpose==='first')return [{tool:'recall',args:{query:'警选'}},{tool:'recall',args:{query:'2号'}},{tool:'vote',args:{target:0}}];
            return {tool:'vote',args:{target:0}};
        }
        return skipNight(v) ?? mockMove(v);
    });
    await addTemporarySeats(host,6,n=>'offline-unpaid-ballot-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const captured=await host.waitForFunction(()=>window.unpaidVoteWindow);
    windowId=await captured.jsonValue();await captured.dispose();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await openSeat(host,2);
    await button(host,'退出房间').click();shorten=true;await button(host,'确认局中离房').click();
    await changed.promise;
    const votes=()=>accepted.filter(a=>a.window_id===windowId && a.seat===3 && a.action==='vote');
    for(let i=0;i<120 && !votes().length;i++)await delay(50);
    assert.equal(prompts.length,purpose==='reserved' ? 2 : 1);
    const ballot=prompts.at(-1);
    assert.ok(ballot.clock.remainingMs>0 && ballot.clock.remainingMs<=7000);
    assert.ok(!ballot.public.vote.candidates.includes(2));
    assert.deepEqual(ballot.options.map(a=>a.tool),purpose==='reserved'?
            ['vote','append_note','update_note','delete_note','recall','set_speech_direction']:
            ['vote','append_note','recall','set_speech_direction']);
    assert.deepEqual(votes().map(a=>a.target),[0]);
    const entry=await waitForDecision(host,{window:windowId,seat:3,tool:'vote',state:'success'});
    assert.equal(entry.requestPurpose,purpose);
    if(purpose==='first'){
        assert.deepEqual(entry.steps.map(s=>[s.tool,s.state]),[['recall','success'],['recall','success'],['vote','success']]);
        assert.deepEqual(entry.steps.slice(0,2).map(s=>s.value.query),['警选','2号']);
    }
});

test('a slow notebook leaves time to vote before the submission cutoff',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const prompts=[];
    const clock=seatClock(3);
    let windowId;
    const accepted=await forwardWithReceipts(host,server.url,clock.receive);
    await host.evaluate(()=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(book,...args){
            const req=put.call(this,book,...args);
            if(this.name==='notebooks' && book.notes.some(n=>n.text==='记下候选人再投票')){
                req.addEventListener('success',event=>{
                    event.stopImmediatePropagation();
                    window.finishBallotNote=()=>req.dispatchEvent(new Event('success'));
                },{once:true});
            }
            return req;
        };
    });
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.private.seat!==3 || v.clock.phase!=='sheriff_vote')return skipNight(v) ?? mockMove(v);
        windowId=v.clock.window;prompts.push(v);
        if(prompts.length===1)return {tool:'append_note',args:{text:'记下候选人再投票'}};
        return {tool:'vote',args:{target:0}};
    });
    await addTemporarySeats(host,6,n=>'offline-reserve-ballot-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>!!window.finishBallotNote);
    clock.shorten(17000);
    const votes=()=>accepted.filter(a=>a.seat===3 && a.window_id===windowId && a.action==='vote');
    for(let i=0;i<100 && !votes().length;i++)await delay(40);
    assert.deepEqual(votes().map(a=>a.target),[0]);
    assert.equal(prompts.length,2);
    assert.ok(prompts[0].clock.remainingMs>10000 && prompts[1].clock.remainingMs<=7000);
    assert.equal(prompts[1].noteStatus,'保存中');
    const entry=await waitForDecision(host,{window:windowId,seat:3,tool:'vote',state:'success'});
    assert.equal(entry.requestPurpose,'reserved');
    await host.evaluate(()=>window.finishBallotNote());
    await waitForDecision(host,{window:windowId,seat:3,tool:'append_note',state:'success'});
});

for(const {title,expired=false,rehost=false,crossWindow=false,slow=false} of [
    {title:'a late third rejection cancels an unpaid correction and immediately abstains'},
    {title:'a late third rejection triggers abstention before the pending notebook receipt',slow:true},
    {title:'a late expired vote preserves notes without clearing earlier failures or retrying the vote',expired:true},
    {title:'a vote receipt after switching windows corrects one recording and leaves the new budget alone',expired:true,crossWindow:true},
    {title:'rehosting during a late vote correction preserves the recorded model request',expired:true,rehost:true},
    {title:'a rehosted pending notebook write keeps the late vote correction',expired:true,rehost:true,slow:true},
]) test(title,{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const submitted=Promise.withResolvers();
    const clock=seatClock(3);
    let original, windowId, user, calls=0, sent=0;
    const accepted=await forwardWithReceipts(host,server.url,clock.receive,(m,route)=>{
        if(route!==clock.socket || m.data?.action!=='vote' || m.data.target!==2)return;
        clock.restore();
        sent++;original=m;windowId=m.data.window_id;submitted.resolve();return false;
    });
    await host.evaluate(()=>{
        const send=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(message.kind==='decision'){
                const v=JSON.parse(message.observation);
                if(v.private.seat===3 && v.clock.phase==='sheriff_vote' && v.feedback?.steps?.some(s=>s.nextAction)){
                    return;
                }
            }
            return send.call(this,message,...args);
        };
    });
    await mockDecisions(context,async v=>{
        if(crossWindow && windowId && v.clock.window!==windowId)return;
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.clock.phase==='sheriff_vote' && v.private.seat===3){
            user=v.roster.find(p=>p.seat===3).user_id;
            if(++calls<3)return {tool:'vote',args:{target:'invalid'}};
            if(slow){
                await holdNoteReceipt(host);
                clock.shorten(17000);
                await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
            }
            return [{tool:'vote',args:{target:2}},{tool:'append_note',args:{text:'核对迟到的投票回执'}}];
        }
        return skipNight(v) ?? mockMove(v);
    },{prompt_tokens:130,completion_tokens:17,total_tokens:147});
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-late-third-'+n,{remember:rehost && n===3});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await submitted.promise;
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await openSeat(host,2);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    const match={window:windowId,seat:3,tool:'vote'};
    const pending=await waitForDecision(host,{...match,state:'unconfirmed'});
    assert.equal(pending.steps[0].state,slow?'note_pending':'success');
    assert.deepEqual([pending.result.inputTokens,pending.result.outputTokens],[130,17]);
    let before;
    if(crossWindow){
        // The immediate successor may give only the sheriff an action. Speech starts a listening checkpoint for every seat.
        let next={window:windowId};
        do {
            await server.advanceCurrent(host,next.window);
            await host.waitForFunction(win=>{
                const phase=document.querySelector('.live-phase');
                return phase && phase.dataset.window!==win;
            },next.window);
            // The sheriff can finish speech_order between two independent attribute reads.
            next=await readGameWindow(host);
        } while(!['day_speech','tie_speech'].includes(next.phase));
        before=await seatCheckpoint(host,user,next.window);
    }
    if(rehost)await host.evaluate(()=>{
        const put=IDBObjectStore.prototype.put;
        IDBObjectStore.prototype.put=function(value,...args){
            const request=put.call(this,value,...args);
            if(this.name==='decisions' && value.steps?.some(step=>step.tool==='vote' && step.lateReceipt)){
                this.transaction.abort();
                window.correctionInterrupted=true;
            }
            return request;
        };
    });
    clock.socket.send(JSON.stringify({op:original.op,request_id:original.request_id,ok:false,error:expired?'deadline_passed':'invalid_target'}));
    const votes=()=>accepted.filter(a=>a.window_id===windowId && a.seat===3 && a.action==='vote');
    if(expired){
        if(rehost){
            await host.waitForFunction(()=>window.correctionInterrupted);
            if(slow){
                const checkpoint=await seatCheckpoint(host,user,windowId);
                assert.deepEqual(checkpoint.pendingNotes[0].completed.map(s=>s.state),['note_pending','expired']);
            }
            await button(host,'关闭侧栏').click();
            await host.reload();
            await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
            await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
            await botRow(host,3).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
        }
        const finalStep=slow?{tool:'append_note',state:'success'}:{tool:'vote',state:'expired'};
        const corrected=await waitForDecision(host,{...match,batchId:pending.batchId,...finalStep});
        assert.deepEqual(corrected.steps.map(s=>s.state),['success','expired']);
        if(slow)assert.equal(corrected.steps[0].value.id,1);
        else assert.deepEqual(corrected.steps[0],pending.steps[0]);
        assert.equal(sent,1);
        assert.equal(corrected.copies,1);
        assert.deepEqual(corrected.decisionKey,pending.decisionKey);
        assert.equal(corrected.input,pending.input);
        if(crossWindow){
            const after=await seatCheckpoint(host,user,before.window);
            assert.deepEqual([after.window,after.count,after.failures],
                [before.window,before.count,before.failures]);
            assert.equal(after.failures,0);
        }
        assert.deepEqual(corrected.result,pending.result);
        assert.equal(corrected.steps[1].nextAction,undefined);
        assert.equal(corrected.outcome,'已过期');
        assert.equal(corrected.failures,2);
        assert.equal(calls,3);
        assert.deepEqual(votes(),[]);
        return;
    }
    for(let i=0;i<100 && !votes().length;i++)await delay(50);
    assert.equal(calls,3);
    assert.deepEqual(votes().map(a=>a.target),[null]);
    const corrected=await waitForDecision(host,{...match,batchId:pending.batchId,state:'failed'});
    assert.equal(corrected.steps[0].state,slow?'note_pending':'success');
    assert.deepEqual([corrected.priorFailures,corrected.failures,corrected.steps[1].lateReceipt.previous],[2,3,'unconfirmed']);
    if(slow){
        await host.evaluate(()=>window.releaseHeldNote());
        const settled=await waitForDecision(host,{...match,batchId:pending.batchId,tool:'append_note',state:'success'});
        assert.deepEqual(settled.steps[1],corrected.steps[1]);
        assert.deepEqual([settled.failures,settled.copies],[3,1]);
        assert.deepEqual(settled.decisionKey,pending.decisionKey);
        assert.deepEqual(votes().map(a=>a.target),[null]);
    }
});

test('a delayed notebook failure triggers the third failure fallback without another server event',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const clock=seatClock(3);
    let win, calls=0;
    const accepted=await forwardWithReceipts(host,server.url,clock.receive);
    await mockDecisions(context,async v=>{
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==3)return;
        win=v.clock.window;
        if(++calls<3)return {tool:'sheriff_candidacy',args:{standing:'invalid'}};
        await host.evaluate(()=>{
            const put=IDBObjectStore.prototype.put;
            IDBObjectStore.prototype.put=function(...args){
                const req=put.apply(this,args);
                if(this.name==='notebooks'){
                    IDBObjectStore.prototype.put=put;
                    req.addEventListener('error',e=>{
                        e.stopImmediatePropagation();
                        window.releaseFailure=()=>req.dispatchEvent(new Event('error'));
                    },{once:true});
                    this.transaction.abort();
                }
                return req;
            };
        });
        clock.shorten(17000);
        await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
        return [{tool:'append_note',args:{text:'仍在考虑'}},{tool:'recall',args:{query:'更早'}}];
    });
    await addTemporarySeats(host,6,n=>'offline-note-failure-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.waitForFunction(()=>!!window.releaseFailure);
    const match={seat:3,window:win,tool:'append_note'};
    const pending=await waitForDecision(host,{...match,state:'note_pending'});
    assert.equal(pending.failures,2);
    await host.evaluate(()=>window.releaseFailure());
    const failed=await waitForDecision(host,{...match,state:'failed'});
    assert.deepEqual([failed.failures,failed.copies],[3,1]);
    const fallback=await waitForDecision(host,{...match,kind:'automatic',tool:'sheriff_candidacy',state:'success'});
    assert.match(fallback.reason,/连续失败 3 轮/);
    assert.deepEqual(accepted.filter(a=>a.seat===3 && a.window_id===win).map(a=>a.standing),[false]);
    assert.equal(calls,3);
});

test('a ballot rejected after its target leaves allows a new vote on the next decision',{timeout:60000},async t=>{
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const host = await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const submitted = Promise.withResolvers(), correction = Promise.withResolvers(), resume = Promise.withResolvers();
    const nextOffer = Promise.withResolvers(), afterDelivery = Promise.withResolvers();
    t.after(() => resume.resolve());
    let socket, original, ballotCalls = 0;
    await forwardWithReceipts(host,server.url,(message,route,seat) => {
        if (message.event === 'private_snapshot' && seat === 3) socket = route;
    },(message,route) => {
        if (route !== socket || message.data?.action !== 'vote' || message.data.target !== 2) return;
        original = message;
        submitted.resolve();
        return false;
    });
    await mockDecisions(context,async view => {
        if (view.clock.phase === 'sheriff_signup') return {tool:'sheriff_candidacy',args:{standing:view.private.seat < 3}};
        if (view.clock.phase !== 'sheriff_vote' || view.private.seat !== 3) return skipNight(view) ?? mockMove(view);
        ballotCalls++;
        if (ballotCalls === 1) return {tool:'vote',args:{target:2}};
        if (ballotCalls === 2) {
            correction.resolve();
            await resume.promise;
            return {tool:'append_note',args:{text:'下一次只从仍在警上的候选人中选票'}};
        }
        if (ballotCalls === 3) {
            nextOffer.resolve(view);
            return {tool:'append_note',args:{text:'已收到上一票的核对结果'}};
        }
        afterDelivery.resolve(view);
        return {tool:'vote',args:{target:0}};
    });
    await addTemporarySeats(host,6,n=>'offline-late-ballot-rejection-'+n);
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    await submitted.promise;
    await host.locator('#tool-handle').click();
    await host.locator('#tool-ai').click();
    await openSeat(host,2);
    await button(host,'退出房间').click();
    await button(host,'确认局中离房').click();
    await correction.promise;
    socket.send(JSON.stringify({op:original.op,request_id:original.request_id,ok:false,error:'invalid_target'}));
    await waitForDecision(host,{window:original.data.window_id,seat:3,tool:'vote',state:'failed'});
    resume.resolve();
    const view = await nextOffer.promise;
    assert.deepEqual({
        allowsVote:view.options.some(a=>a.tool==='vote'),
        receivedRejection:view.feedback.corrections?.some(step => step.window === original.data.window_id &&
            step.tool === 'vote' && step.state === 'failed' && step.lateReceipt?.code === 'invalid_target') ?? false,
    },{allowsVote:true,receivedRejection:true},'the next decision must receive the final rejection and a fresh vote option');
    assert.equal((await afterDelivery.promise).feedback.corrections,undefined);
});

test('same-window history recovery allows an interrupted recall to retry',{timeout:60000},async t=>{
    const server = await gameServer(t), {context,origin} = await openReleaseBrowser(t);
    const host = await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let socket, hand;
    await forwardWithReceipts(host,server.url,(message,route,seat) => {
        if (message.event === 'private_snapshot' && seat === 3) { socket = route; hand = message; }
    });
    await host.evaluate(() => {
        const getAll = IDBObjectStore.prototype.getAll;
        IDBObjectStore.prototype.getAll = function(...args) {
            const request = getAll.apply(this,args);
            if (this.name === 'snapshots' && window.holdRecall) {
                window.holdRecall = false;
                request.addEventListener('success',event => {
                    event.stopImmediatePropagation();
                    window.releaseRecall = () => request.dispatchEvent(new Event('success'));
                },{once:true});
            }
            return request;
        };
    });
    const views = [], finished = Promise.withResolvers();
    await mockDecisions(context,async view => {
        if (view.clock.phase === 'sheriff_signup') return {tool:'sheriff_candidacy',args:{standing:view.private.seat < 2}};
        if (view.clock.phase !== 'sheriff_vote' || view.private.seat !== 3) return skipNight(view) ?? mockMove(view);
        views.push(view);
        if (views.length === 1) await host.evaluate(() => { window.holdRecall = true; });
        if (views.length <= 2) return {tool:'recall',args:{query:'警选'}};
        finished.resolve();
        return {tool:'vote',args:{target:0}};
    });
    await addTemporarySeats(host,6,n=>'offline-recall-recovery-'+n);
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    await host.waitForFunction(() => !!window.releaseRecall);
    // A higher watermark with no events requests a history replay in the same voting window.
    socket.send(JSON.stringify({event:'event_batch',stream:'public',room_id:hand.room_id,game_id:hand.game_id,
        window_id:hand.window_id,version:hand.version,water:String(BigInt(hand.public_seq)+1n),events:[],truncated:false}));
    await waitForDecision(host,{window:hand.window_id,seat:3,tool:'recall',state:'failed'});
    await host.evaluate(() => window.releaseRecall());
    await finished.promise;
    assert.equal(views.length,3);
    assert.ok(views.every(view=>view.options.some(a=>a.tool==='recall')));
    assert.match(views[1].feedback.steps[0].detail,/同步/);
    assert.equal(views[2].feedback.steps[0].state,'success');
});

test('both signup choices survive a delayed snapshot, a changed candidate list and same-window rehosting',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const peer=Promise.withResolvers(), last=Promise.withResolvers();
    t.after(()=>{peer.resolve();last.resolve();});
    const routes=new Map(), held=[], views=[0,0];
    let hold=false, window;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot')routes.set(route,seat);
        if(hold && routes.get(route)===0 && ['room_snapshot','private_snapshot'].includes(m.event)){
            held.push([route,m]);return false;
        }
    },(m,route)=>{
        if(m.data?.action==='sheriff_candidacy' && routes.get(route)===0)hold=true;
    });
    await mockDecisions(context,async v=>{
        if(v.clock.phase!=='sheriff_signup')return skipNight(v) ?? mockMove(v);
        window=v.clock.window;
        const seat=v.private.seat;
        if(seat<2)views[seat]++;
        if(seat===2)await peer.promise;
        if(seat===5)await last.promise;
        const declaration={tool:'sheriff_candidacy',args:{standing:seat===0 || seat===2}};
        return seat<2 ? [declaration,declaration,{tool:'sheriff_candidacy',args:{standing:!declaration.args.standing}}] : declaration;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-signup-'+n,{remember:n<2});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const signups=()=>accepted.filter(a=>a.action==='sheriff_candidacy' && a.window_id===window);
    for(let i=0;i<250 && signups().filter(a=>a.seat<2).length<2;i++)await delay(40);
    assert.deepEqual(signups().filter(a=>a.seat<2).map(a=>[a.seat,a.standing]).sort(),[[0,true],[1,false]]);
    await host.waitForFunction(win=>[0,1].every(seat=>Object.keys(sessionStorage)
        .filter(key=>key.startsWith('lycan:host:batch:')).map(key=>JSON.parse(sessionStorage.getItem(key)))
        .some(f=>f.window===win && f.steps?.length===3 && f.steps[0].args.standing===(seat===0) &&
            f.steps[0].state==='success' && f.steps[1].state==='success' && f.steps[2].state==='skipped' &&
            f.steps[2].detail===(seat===0?'已保留上警选择':'已保留不上警选择'))),window);
    peer.resolve();
    for(let i=0;i<100 && !held.some(([,m])=>m.current_game?.candidates?.includes(2));i++)await delay(40);
    assert.ok(held.some(([,m])=>m.current_game?.candidates?.includes(2)));
    hold=false;for(const [route,m] of held)route.send(JSON.stringify(m));
    await host.reload();await host.locator('.live-phase[data-window="'+window+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    for(const n of [0,1])await botRow(host,n).getByRole('checkbox').check();
    await button(host,'拉入当前房间').click();
    for(const n of [0,1])await botRow(host,n).getByRole('status').filter({hasText:n+' 号席'}).waitFor();
    await delay(300);
    assert.deepEqual(views,[1,1]);
    assert.equal(signups().filter(a=>a.seat<2).length,2);
});

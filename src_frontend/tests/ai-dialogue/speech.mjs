import assert from 'node:assert/strict';
import test from 'node:test';
import {gameServer} from '../game-server.mjs';
import {LISTEN_COOLDOWN_MS} from '../../src/ai/budget.ts';
import {openReleaseBrowser} from '../release-browser.mjs';
import {button,forwardSocket,player} from '../room-browser.mjs';
import {addSeat,addTemporarySeats,botRow,openSeat,hostedRoom,mockDecisions,mockMove,recordedDecisionMetrics,tab,watchRoom} from '../hosted-room.mjs';
import {latestSpeech,forwardWithReceipts,waitForDecision,delay,move,raw,skipNight,campaignBudgetMove} from '../fixtures/ai-dialogue.mjs';

for(const [skill,role] of [['self_destruct','werewolf'],['self_destruct_attack','white_wolf_king'],['duel','knight']])
test('a listener can interrupt the first public line with '+skill,{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const size=skill==='self_destruct'?6:10;
    const host=await hostedRoom(context,origin,server,size===6?'six_player_open':'ten_knight_white_wolf_king',{spectate:true});
    const line='请各位核对我的发言。', views=[];
    let actor;
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:false}};
        if(v.clock.phase!=='day_speech')return skipNight(v) ?? mockMove(v);
        if(v.private.seat===v.public.speaker){
            // If the selected skill holder speaks first, hand over without waking the audience.
            if(v.private.role===role)return {tool:'end_speak',args:{}};
            if(!latestSpeech(v))return {tool:'speak',args:{text:line}};
            return;
        }
        views.push(v);
        const option=v.options.find(a=>a.skill===skill);
        if(actor!==undefined || !option || v.private.role!==role)return {tool:'wait',args:{}};
        actor=v.private.seat;
        return move(option,{targets:option.max_targets ? [v.public.speaker] : []});
    });
    await addTemporarySeats(host,size,n=>'offline-interrupt-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="day_speech"]').waitFor({timeout:20000});
    const interrupted=()=>trace.accepted.find(a=>a.skill===skill && a.seat===actor);
    for(let i=0;i<150 && !interrupted();i++)await delay(40);
    const action=interrupted();
    assert.ok(action,'the fixture accepted the interrupt before a full cooldown elapsed');
    const decision=views.find(v=>v.private.seat===actor);
    assert.equal(action.window_id,decision.clock.window);
    assert.notEqual(action.seat,decision.public.speaker);
    assert.ok(raw(decision).some(e=>e.text===line && e.window_id===action.window_id));
    assert.deepEqual(action.targets,skill==='self_destruct'?[]:[decision.public.speaker]);
});

for(const dispatched of [false,true]) test(dispatched
    ? 'a listening knight replaces an in-flight decision before the cooldown when a target leaves'
    : 'a queued listener consumes the updated duel targets exactly once when a player leaves',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'ten_knight_white_wolf_king',{spectate:true});
    await host.clock.install();
    if(!dispatched)await host.evaluate(()=>{
        const send=Worker.prototype.postMessage;
        Worker.prototype.postMessage=function(message,...args){
            if(message.kind==='decision' && !window.queuedDuel){
                const v=JSON.parse(message.observation);
                if(v.private.seat!==v.public.speaker && v.options.some(a=>a.skill==='duel')){
                    window.queuedDuel=v;return;
                }
            }
            return send.call(this,message,...args);
        };
    });
    const views=[], sent=Promise.withResolvers(), reply=Promise.withResolvers();
    t.after(()=>reply.resolve());
    await mockDecisions(context,async v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:false}};
        if(v.clock.phase!=='day_speech')return skipNight(v) ?? mockMove(v);
        if(v.private.seat===v.public.speaker){
            if(v.private.role==='knight')return {tool:'end_speak',args:{}};
            if(!latestSpeech(v))return {tool:'speak',args:{text:'请核对场上的人数。'}};
            return;
        }
        if(v.private.role==='knight'){
            views.push(v);
            if(dispatched && views.length===1){sent.resolve(v);await reply.promise;}
        }
        return {tool:'wait',args:{}};
    });
    const changed=Promise.withResolvers();
    let leaving;
    if(dispatched)host.on('websocket',socket=>socket.on('framereceived',({payload})=>{
        const m=JSON.parse(payload);
        if(leaving!==undefined && m.event==='private_snapshot' && m.current_game?.seat===views[0]?.private.seat &&
            m.actions.some(a=>a.skill==='duel' && !a.candidates.includes(leaving)))changed.resolve();
    }));
    await addTemporarySeats(host,10,n=>'offline-queued-duel-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const first=dispatched ? await sent.promise : await host.waitForFunction(()=>window.queuedDuel).then(h=>h.jsonValue());
    const targets=v=>v.options.find(a=>a.skill==='duel').candidates;
    leaving=targets(first).find(seat=>seat!==first.public.speaker && trace.roles.get(seat)==='villager');
    assert.notEqual(leaving,undefined);
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await openSeat(host,leaving);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    if(dispatched){
        await changed.promise;
        reply.resolve();
    }
    const entry=await waitForDecision(host,{window:first.clock.window,seat:first.private.seat,tool:'wait',state:'success'});
    assert.equal(entry.requestPurpose,dispatched?'replacement':'first');
    assert.equal(views.length,dispatched?2:1);
    assert.ok(!targets(views.at(-1)).includes(leaving));
    const user=first.roster.find(p=>p.seat===first.private.seat).user_id;
    const saved=()=>host.evaluate(id=>JSON.parse(Object.entries(sessionStorage).find(([k])=>k.startsWith('lycan:host:requests:') &&
        JSON.parse(k.slice('lycan:host:requests:'.length))[2]===id)[1]),user);
    assert.equal((await saved()).listening.pending,false);
    await host.clock.fastForward(LISTEN_COOLDOWN_MS);
    assert.equal((await saved()).count,dispatched?2:1);
});

test('a speaker can use a skill after speaking, or hand over immediately with one inference',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const roles=new Map(), turns=new Map();
    let invalidNotes=0, noteFallback=false;
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let interruptSocket, interruptWindow, interruptRequest, confirmed=false, releaseBoard=false;
    const skillSpeech='我先发言，再使用技能。';
    let speechSocket, speechRequest;
    const held=[], afterInterrupt=[];
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && m.current_game)roles.set(seat,m.current_game.role);
        // The skill still depends on confirmed speech. Its echo is available only during replay.
        if(route===speechSocket && ((m.ok && m.request_id===speechRequest) ||
            (m.event==='event_batch' && m.events.some(e=>e.text===skillSpeech))))return false;
        if(route!==interruptSocket)return;
        if(m.request_id===interruptRequest && m.ok)confirmed=true;
        if(!releaseBoard && m.window_id!==interruptWindow &&
            ['room_snapshot','private_snapshot','calibration','event_batch'].includes(m.event)){
            held.push(m);return false;
        }
    },(m,route)=>{
        if(m.data?.text===skillSpeech){speechSocket=route;speechRequest=m.request_id;}
        if(route===interruptSocket && m.data?.window_id===interruptWindow)afterInterrupt.push(m.data.action);
        if(m.data?.window_id===interruptWindow && m.data?.action==='use_skill'){
            interruptSocket=route;interruptRequest=m.request_id;
        }
    });
    await mockDecisions(context,v=>{
        const opt=name=>v.options.find(a=>a.tool===name);
        if(v.clock.phase==='sheriff_signup') {
            if(v.private.seat===0) {
                if(invalidNotes<2){
                    assert.ok(opt('append_note'));
                    return move(opt('append_note'),{text:++invalidNotes===1?'   ':'🐺'.repeat(201)});
                }
                if(!noteFallback) assert.ok(opt('append_note') && v.feedback.steps.some(s=>s.detail.includes('笔记')));
                noteFallback=true;
            }
            const firstGood=[...roles].find(([,role])=>role!=='werewolf')?.[0];
            return move(opt('sheriff_candidacy'),{standing:v.private.role==='werewolf' || v.private.seat===firstGood});
        }
        if(v.clock.phase!=='sheriff_speech' || v.public.speaker!==v.private.seat)
            return skipNight(v) ?? mockMove(v);
        const state=turns.get(v.clock.window) ?? {seat:v.private.seat, calls:[]};
        turns.set(v.clock.window,state);
        const skill=v.options.find(a=>a.skill==='self_destruct');
        if(skill && turns.size>1){
            assert.ok(v.task.includes(skill.tool) && v.task.includes('交棒前调用对应工具'));
            interruptWindow=v.clock.window;
        }
        const action=skill && turns.size>1
            ? [move(skill),move(opt('speak'),{text:skillSpeech}),move(opt('end_speak'))]
            : [move(opt('end_speak')),move(opt('speak'),{text:'我说完了。'}),move(opt('append_note'),{text:'发言交棒之前保存'})];
        state.calls.push(action.map(a=>a.tool));
        return action;
    });
    await addTemporarySeats(host,6,n=>'offline-speech-tool-'+n);
    await button(host,'关闭侧栏').click(); await button(host,'开始发牌').click();
    await host.waitForFunction(()=>document.querySelector('.live-phase')?.dataset.phase==='sheriff_speech');
    for(let i=0;i<300 && !(confirmed && held.length);i++)await delay(50);
    assert.ok(confirmed && held.length);
    await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    releaseBoard=true;for(const m of held)interruptSocket.send(JSON.stringify(m));
    assert.equal(invalidNotes,2);
    assert.ok(accepted.some(a=>a.action==='sheriff_candidacy' && a.seat===0));
    const first=[...turns.entries()][0];
    assert.ok(first);
    assert.deepEqual(first[1].calls,[['end_speak','speak','append_note']]);
    const writes=window=>accepted.filter(a=>a.window_id===window && a.seat===turns.get(window)?.seat);
    assert.deepEqual(writes(first[0]).map(a=>a.action),['game_chat','end_speech']);
    const recorded=await host.waitForFunction(async windowId=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        try {
            const entries=await new Promise(ok=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);});
            return entries.find(e=>e.window===windowId && e.result?.calls?.some(c=>c.tool==='speak'))?.steps;
        } finally { db.close(); }
    },first[0]);
    assert.deepEqual((await recorded.jsonValue()).map(s=>[s.tool,s.state,s.index]),[['append_note','success',2],['speak','success',1],['end_speak','success',0]]);
    await recorded.dispose();
    const skill=accepted.find(a=>a.window_id===interruptWindow && a.action==='use_skill');
    assert.ok(skill);
    assert.deepEqual(writes(skill.window_id).map(a=>a.action),['game_chat','use_skill']);
    assert.deepEqual(turns.get(skill.window_id).calls,[['use_skill_'+skill.skill_instance_id,'speak','end_speak']]);
    const batch=await host.waitForFunction(async win=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        try {
            const rows=await new Promise(ok=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);});
            return rows.find(e=>e.window===win && e.steps?.some(s=>s.tool.startsWith('use_skill_') && s.state==='success'))?.steps;
        } finally {db.close();}
    },skill.window_id);
    assert.deepEqual((await batch.jsonValue()).map(s=>s.state),['success','success','expired']);
    await batch.dispose();
    assert.deepEqual(afterInterrupt,[]);
});

test('a failed withdrawal preserves interleaved notes, recall and speech but blocks handoff',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let seat, window, feedback, second;
    await mockDecisions(context,v=>{
        const option=name=>v.options.find(a=>a.tool===name);
        if(v.clock.phase==='sheriff_signup')return move(option('sheriff_candidacy'),{standing:v.private.seat<4});
        if(v.clock.phase==='sheriff_speech' && v.private.seat===v.public.speaker && v.options.some(a=>a.tool==='sheriff_candidacy')){
            seat??=v.private.seat;
            if(seat===v.private.seat && !window){
                window=v.clock.window;
                return [move(option('end_speak')),move(option('speak'),{text:'我想先说明判断。'}),
                    move(option('append_note'),{text:'第一条'}),move(option('recall'),{query:'3号'}),
                    move(option('recall'),{query:'警选'}),move(option('append_note'),{text:'第二条'}),
                    move(option('sheriff_candidacy'),{standing:'非法值'})];
            }
            if(seat===v.private.seat && v.clock.window===window){
                feedback=v.feedback;
                assert.deepEqual(v.notes.map(n=>n.text),['第一条','第二条']);
                assert.match(v.task,/本窗已经发过言.*只补遗漏/);
                assert.match(v.task,/仍缺少足以改变判断的关键事实/);
                assert.ok(option('append_note') && option('speak'));
                assert.ok(option('end_speak') && option('recall'));
                assert.match(feedback.steps.find(step=>step.state==='failed').detail,/standing 收到 "非法值".*\[false\]/);
                return [move(option('sheriff_candidacy'),{standing:false}),move(option('append_note'),{text:'准备退水'})];
            }
            if(v.private.seat!==seat && second===undefined){
                second=v.private.seat;
                return [move(option('sheriff_candidacy'),{standing:false}),move(option('speak'),{text:'我发言后退水。'})];
            }
        }
        return skipNight(v) ?? mockMove(v);
    });
    await addTemporarySeats(host,6,n=>'offline-partial-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    // Both withdrawals can finish the speech phase between two UI polls.
    for(let i=0;i<750 && !trace.accepted.some(a=>a.seat===second && a.phase==='sheriff_speech' && a.standing===false);i++)await delay(60);
    assert.deepEqual(feedback?.steps.map(s=>[s.tool,s.state]),[
        ['append_note','success'],['recall','success'],['recall','success'],['append_note','success'],
        ['speak','success'],['sheriff_candidacy','failed'],['end_speak','skipped']]);
    const withdrawal=await waitForDecision(host,{window,seat,tool:'sheriff_candidacy',state:'success'});
    assert.deepEqual(withdrawal.steps.map(s=>s.tool),['append_note','sheriff_candidacy']);
    assert.equal(withdrawal.outcome,'已受理');
    assert.deepEqual(feedback.steps.filter(s=>s.tool==='recall').map(s=>s.value.query),['3号','警选']);
    for(const who of [seat,second])
        assert.deepEqual(trace.accepted.filter(a=>a.seat===who && a.phase==='sheriff_speech').map(a=>a.action),['game_chat','sheriff_candidacy']);
});

test('three failed batches preserve the candidate’s speech, hand over once and still allow withdrawal in sheriff PK',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let failures=0, speechWindow, afterHandoff;
    await mockDecisions(context,v=>{
        const seat=v.private.seat, phase=v.clock.phase;
        if(seat===0 && failures===3 && v.clock.window!==speechWindow)afterHandoff??=v.feedback;
        if(phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:seat<2}};
        if(phase==='sheriff_speech' && v.public.speaker===seat){
            if(seat!==0)return {tool:'end_speak',args:{}};
            speechWindow=v.clock.window;
            const invalid={tool:'sheriff_candidacy',args:{standing:'invalid'}};
            if(failures===1){
                const [failed,skipped]=v.feedback.steps;
                assert.equal(failed.state,'failed');
                assert.equal(skipped.state,'skipped');
                assert.match(skipped.detail,/前项未成功，未执行.*standing.*invalid/);
            }
            if(++failures<3)return failures===1 ? [invalid,invalid] : invalid;
            return [{tool:'speak',args:{text:'这轮我继续竞选。'}},invalid,{tool:'end_speak',args:{}}];
        }
        if(phase==='sheriff_vote')return {tool:'vote',args:{target:seat%2}};
        if(phase==='tie_speech' && seat===0)return {tool:'sheriff_candidacy',args:{standing:false}};
        return skipNight(v) ?? mockMove(v);
    });
    await addTemporarySeats(host,6,n=>'offline-pk-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const withdrew=()=>trace.accepted.some(a=>a.seat===0 && a.phase==='tie_speech' && a.voteKind==='sheriff' && a.standing===false);
    for(let i=0;i<400 && !withdrew();i++)await delay(50);
    assert.ok(withdrew());
    assert.equal(failures,3);
    assert.equal(afterHandoff.steps[0].tool,'end_speak');
    assert.equal(afterHandoff.modelBeforeAutomatic.window,speechWindow);
    assert.deepEqual(afterHandoff.modelBeforeAutomatic.steps.map(s=>[s.tool,s.state]),[
        ['speak','success'],['sheriff_candidacy','failed'],['end_speak','skipped'],
    ]);
    assert.deepEqual(trace.accepted.filter(a=>a.seat===0 && a.window_id===speechWindow).map(a=>a.action),['game_chat','end_speech']);
    const metrics=await recordedDecisionMetrics(host);
    assert.deepEqual([metrics[0].invalid,metrics[0].invalidCalls],[3,4]);
});

for(const changedWindow of [false,true]) test('a rehosted candidate verifies its tenth speech batch '+
    (changedWindow?'and leaves the old withdrawal in the recording':'and finishes the chosen withdrawal'),{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const spoken=Promise.withResolvers(), line='我发言后正式退水。';
    let actor,windowId,oldSocket,chatId,calls=0;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(route!==oldSocket)return;
        if(m.ok && m.request_id===chatId)spoken.resolve();
        return false; // The new host must verify the chat from its own feed.
    },(m,route)=>{
        if(m.data?.text===line){oldSocket=route;chatId=m.request_id;}
    });
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==v.public.speaker)return {tool:'wait',args:{}};
        actor??=v.private.seat;windowId??=v.clock.window;
        if(v.clock.window!==windowId)return;
        if(++calls<10)return campaignBudgetMove(calls);
        return [{tool:'sheriff_candidacy',args:{standing:false}},{tool:'speak',args:{text:line}}];
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-resumed-batch-'+n,{remember:n<3});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await spoken.promise;
    const checkpoint=await host.evaluate(()=>Object.entries(sessionStorage).filter(([k])=>k.startsWith('lycan:host:requests:'))
        .map(([,v])=>JSON.parse(v)).find(v=>v.count===10));
    assert.deepEqual(checkpoint?.pendingBatch?.remaining.map(c=>c.tool),['speak','sheriff_candidacy']);
    await host.reload();await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    if(changedWindow){
        await server.advanceCurrent(host,windowId);
        await host.waitForFunction(win=>document.querySelector('.live-phase')?.dataset.window!==win,windowId);
    }
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,actor).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    const writes=()=>accepted.filter(a=>a.seat===actor && a.window_id===windowId);
    const {steps}=await waitForDecision(host,{window:windowId,seat:actor,kind:'restored'});
    assert.deepEqual(steps.map(s=>[s.tool,s.state,s.detail]),[
        ['speak','success','已受理'],changedWindow?['sheriff_candidacy','expired','原行动窗口已结束']:['sheriff_candidacy','success','已受理'],
    ]);
    assert.deepEqual(writes().map(a=>[a.action,a.standing]),changedWindow?[['game_chat',undefined]]:[['game_chat',undefined],['sheriff_candidacy',false]]);
    assert.equal(calls,10);
});

for(const requestNumber of [1,10]) test(requestNumber===1
    ? 'an acknowledged sequence with a missing first speech echo still lets the speaker hand off'
    : 'a lost tenth speech allows one handoff and its late receipt preserves the earlier note',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const line='我说完了，请下一位发言。', writes=[];
    let windowId,actor,speechId,socket,receipt,calls=0;
    await forwardWithReceipts(host,server.url,(m,route)=>{
        if(route!==socket)return;
        if(m.request_id===speechId && m.ok){receipt=m;return false;}
        if(m.events?.some(e=>e.text===line))return false;
    },(m,route)=>{
        if(m.data?.text===line){socket=route;speechId=m.request_id;}
        if(route===socket && m.data?.window_id===windowId)writes.push(m.data);
    });
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==v.public.speaker)return {tool:'wait',args:{}};
        windowId??=v.clock.window;actor??=v.private.seat;
        if(v.clock.window!==windowId)return;
        if(++calls<requestNumber)return campaignBudgetMove(calls);
        return [{tool:'end_speak',args:{text:'交棒时忽略此项'}},{tool:'speak',args:{text:line,extra:'私有多余字段'}},
            {tool:'append_note',args:{text:'本次发言的依据'}}];
    });
    await addTemporarySeats(host,6,n=>'offline-lost-speech-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor();
    for(let i=0;i<300 && !(receipt && writes.length>=2);i++)await delay(50);
    assert.ok(receipt);
    assert.deepEqual(writes.map(w=>w.action),['game_chat','end_speech']);
    assert.ok(BigInt(writes[1].sequence)>BigInt(writes[0].sequence));
    assert.ok(!('extra' in writes[0]) && !('text' in writes[1]));
    let batchId;
    for(const state of ['unconfirmed','success']){
        if(state==='success')socket.send(JSON.stringify(receipt));
        const model=await waitForDecision(host,{window:windowId,seat:actor,batchId,tool:'speak',state});
        batchId??=model.batchId;
        assert.deepEqual(model.steps.map(s=>[s.tool,s.state]),[['append_note','success'],['speak',state],['end_speak','success']]);
        assert.equal(model.steps[0].index,2);
        assert.equal(model.steps[0].value.id,requestNumber===1?1:2);
        const speech=model.steps[1];
        assert.equal(speech.protocolCheck.window,windowId);
        assert.ok(BigInt(speech.protocolCheck.lastSequence)>=BigInt(speech.sequence));
        if(state==='success')assert.deepEqual(speech.lateReceipt,{previous:'unconfirmed',state:'accepted'});
        assert.ok(!JSON.stringify(model).includes('私有多余字段') && !JSON.stringify(model).includes('交棒时忽略此项'));
    }
    assert.equal(calls,requestNumber);
    assert.equal(writes.length,2);
});

for(const canSpeak of [false,true]) test(canSpeak
    ? 'a hosted speaker can use all ten requests before automatic handoff'
    : 'a hosted seat automatically passes or hands off when only finishing actions remain',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    let night, speech;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event!=='private_snapshot' || !m.current_game)return;
        if(!night && m.actions.some(a=>a.action==='pass'))night={seat,window:m.window_id,calls:0};
        if(!speech && m.actions.some(a=>a.action==='end_speech'))speech={seat,window:m.window_id,calls:0};
        const target=[night,speech].find(s=>s && s.seat===seat && s.window===m.window_id);
        if(!target)return;
        // Public chat remains actionable until permission is lost or the window budget is spent.
        const actions=m.actions.filter(a=>target===night ? a.action==='pass' :
            a.action==='end_speech' || (canSpeak && a.action==='game_chat' && a.channel==='game'));
        route.send(JSON.stringify({...m,actions}));
        return false;
    });
    await mockDecisions(context,v=>{
        if(v.clock.window===night?.window && v.private.seat===night.seat)night.calls++;
        if(v.clock.window===speech?.window && v.private.seat===speech.seat){
            speech.calls++;
            const speak=v.options.find(a=>a.tool==='speak');
            if(speak)return move(speak,{text:'第'+speech.calls+'批公开发言'});
        }
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        return skipNight(v) ?? mockMove(v);
    });
    await addTemporarySeats(host,6,n=>'offline-auto-finish-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    for(let i=0;i<600 && !speech;i++)await delay(50);
    assert.ok(night && speech,'reached both the night skill window and the speaking window');
    const messages=canSpeak ? 10 : 0;
    for(const [target,tool,writes] of [[night,'pass',['pass']],[speech,'end_speak',[...Array(messages).fill('game_chat'),'end_speech']]]){
        const {reason}=await waitForDecision(host,{seat:target.seat,window:target.window,kind:'automatic',tool,state:'success'});
        assert.equal(reason,target===speech && canSpeak ? '已用完本窗 10 次调用' : '本窗只剩结束行动');
        assert.deepEqual(accepted.filter(a=>a.seat===target.seat && a.window_id===target.window).map(a=>a.action),writes);
    }
    assert.equal(night.calls,0);
    assert.equal(speech.calls,messages);
});

test('a hosted knight sheathes once without a model request when pursuit has no targets',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'awakened_knight',{spectate:true});
    let wolf, pursuit, requests=0;
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event!=='private_snapshot' || !m.current_game)return;
        if(m.current_game.role==='werewolf')wolf=seat;
        const reply=m.actions.find(a=>a.action==='decision');
        if(m.current_game.role!=='awakened_knight' || !reply)return;
        // Replay the private offer after all remaining candidates have left.
        pursuit={seat,window:m.window_id,tool:'reply_'+reply.decision_id};
        route.send(JSON.stringify({...m,actions:[{...reply,choices:['reject'],min_targets:0,max_targets:0,candidates:[]}]}));
        return false;
    });
    await mockDecisions(context,v=>{
        if(v.clock.phase==='duel_pursuit')requests++;
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:false}};
        if(v.clock.phase==='day_speech' && v.options.some(a=>a.tool==='end_speak')){
            const duel=v.options.find(a=>a.skill==='awakened_duel');
            return duel ? move(duel,{targets:[wolf]}) : {tool:'end_speak',args:{}};
        }
        return skipNight(v) ?? mockMove(v);
    });
    await addTemporarySeats(host,12,n=>'offline-sheathe-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    for(let i=0;i<900 && !pursuit;i++)await delay(50);
    assert.ok(pursuit,'reached a pursuit window');
    const record=await waitForDecision(host,{...pursuit,kind:'automatic',state:'success'});
    assert.equal(record.reason,'没有可选目标，自动放弃');
    assert.equal(requests,0);
    assert.deepEqual(accepted.filter(a=>a.seat===pursuit.seat && a.window_id===pursuit.window)
        .map(a=>[a.action,a.choice,a.targets]),[['decision','reject',[]]]);
});

test('a speaker hands off while its model is still thinking if speaking permission disappears',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const rooms=new Map(), hands=new Map(), thinking=Promise.withResolvers();
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='room_snapshot')rooms.set(route,m);
        if(m.event==='private_snapshot' && m.current_game)hands.set(seat,{route,hand:m});
    });
    await mockDecisions(context,v=>{
        if(v.clock.phase==='sheriff_signup')return {tool:'sheriff_candidacy',args:{standing:v.private.seat<3}};
        if(v.options.some(a=>a.tool==='end_speak')){
            thinking.resolve(v);
            return; // Leave the paid request outstanding while its permissions change.
        }
        return skipNight(v) ?? mockMove(v);
    });
    await addTemporarySeats(host,6,n=>'offline-thinking-handoff-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    const v=await thinking.promise;
    assert.ok(v.options.some(a=>a.tool==='speak'));
    const seat=v.private.seat, window=v.clock.window, {route,hand}=hands.get(seat), room=rooms.get(route);
    const version=String(BigInt(room.version)+1n);
    route.send(JSON.stringify({...room,version,remaining_ms:5000}));
    route.send(JSON.stringify({...hand,version,remaining_ms:5000,actions:hand.actions.filter(a=>a.action==='end_speech')}));
    const record=await waitForDecision(host,{seat,window,kind:'automatic',tool:'end_speak',state:'success'});
    assert.equal(record.reason,'本窗只剩结束行动');
    assert.deepEqual(accepted.filter(a=>a.seat===seat && a.window_id===window).map(a=>a.action),['end_speech']);
});

test('a speaker can send multiple messages per batch before its first public echo and still hand off after two batches',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const line='回执已经返回，回显稍后送达。';
    const held=[], writes=[];
    const nextWindow=[];
    const release=Promise.withResolvers();
    t.after(()=>release.resolve());
    let socket, window, speaker, feedback, submitFirst, allowEcho=false, handoff=false, handoffId, confirmed=false, speakerCalls=0;
    await forwardSocket(host,server.url,server.url,(m,route,upstream)=>{
        if(m.data?.text===line)socket=route;
        if(route===socket && m.data?.action && m.data.window_id===window){
            writes.push(m.data.action);
            // Leave the socket free to observe an accidental concurrent submission.
            if(writes.length===1){submitFirst=()=>upstream.send(JSON.stringify(m));return false;}
            if(m.data.action==='end_speech'){handoff=true;handoffId=m.request_id;}
        }
    },(m,route)=>{
        if(route===socket && handoff && m.request_id===handoffId && m.ok)confirmed=true;
        if(route===socket && handoff && m.event && m.window_id!==undefined && m.window_id!==window){
            nextWindow.push(m);return false;
        }
        // Preserve stream order while simulating a slow public echo.
        if(route===socket && !allowEcho && m.stream==='public' && m.events && (held.length || m.events.some(e=>e.text===line))){
            held.push(m);return false;
        }
    });
    await mockDecisions(context,async v=>{
        const option=name=>v.options.find(a=>a.tool===name);
        if(v.clock.phase==='sheriff_signup')return move(option('sheriff_candidacy'),{standing:v.private.seat<3});
        if(v.clock.phase==='sheriff_speech' && v.public.speaker===v.private.seat){
            if(!window || v.clock.window===window)speakerCalls++;
            if(!window){
                window=v.clock.window;
                speaker=v.private.seat;
                return [line,'第二条公开消息','第三条公开消息'].map(text=>move(option('speak'),{text}));
            }
            if(v.clock.window===window){
                if(!option('end_speak'))return mockMove(v);
                assert.match(v.task,/本窗已经发过言.*只补遗漏/);
                assert.match(v.task,/这批游戏操作只确认了发言.*sheriff_candidacy/);
                if(speakerCalls===2){
                    assert.ok(option('speak'));
                    await release.promise;
                    return ['第二批第一条','第二批最后一条'].map(text=>move(option('speak'),{text}));
                }
                assert.ok(option('speak') && !option('wait'));
                feedback=v.feedback;
                return move(option('end_speak'));
            }
        }
        return skipNight(v) ?? mockMove(v);
    });
    await addTemporarySeats(host,6,n=>'offline-repeat-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor({timeout:45000});
    for(let i=0;i<200 && !submitFirst;i++)await delay(40);
    await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    assert.deepEqual(writes,['game_chat'],'only one command may be in flight on this seat');
    submitFirst();
    for(let i=0;i<200 && (!held.length || writes.length<2);i++)await delay(40);
    assert.ok(held.length && writes.length>=2,'the second message was sent before the first echo arrived');
    allowEcho=true; for(const event of held)socket.send(JSON.stringify(event));
    const record=await waitForDecision(host,{window,seat:speaker,tool:'speak',state:'success'});
    assert.deepEqual(record.steps.map(s=>[s.tool,s.state]),Array(3).fill(['speak','success']));
    assert.deepEqual(writes,Array(3).fill('game_chat'));
    release.resolve();
    for(let i=0;i<300 && !(confirmed && nextWindow.length);i++)await delay(40);
    assert.ok(confirmed && nextWindow.length,JSON.stringify({speakerCalls,writes,confirmed,nextWindow:nextWindow.length}));
    await delay(200);
    assert.equal(speakerCalls,3,'a confirmed handoff closes the old menu even before the next snapshot');
    assert.deepEqual(writes,[...Array(5).fill('game_chat'),'end_speech']);
    assert.deepEqual(feedback.steps.map(step=>step.state),['success','success']);
    handoff=false;for(const m of nextWindow)socket.send(JSON.stringify(m));
});

import assert from 'node:assert/strict';
import test from 'node:test';
import {gameServer} from './game-server.mjs';
import {openReleaseBrowser} from './release-browser.mjs';
import {button,enter,forwardSocket,player} from './room-browser.mjs';
import {verifyCampaign} from './election-evidence.mjs';
import {addSeat,botRow,openSeat,finishBoard,hostedRoom,mockDecisions,mockMove,selectDeal,tab,watchRoom} from './hosted-room.mjs';

const delay=ms=>new Promise(r=>setTimeout(r,ms));
const move=(option,fields={})=>({option:option.option,targets:[],helpers:[],choice:'',text:'',...fields});
const raw=v=>v.history.flatMap(h=>h.recent);

function skipNight(v){
    if(v.clock.phase!=='night_actions')return;
    const skip=v.options.find(a=>a.action==='pass') ?? v.options.find(a=>a.action==='wait');
    if(skip)return move(skip);
}

test('DeepSeek recovers a public speech once and can act after both attempts time out',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const speeches=new Map(), clocks=new Map(), seats=new Map(), pending=new Map(), accepted=[];
    const late=Promise.withResolvers();
    t.after(()=>late.resolve());
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(!m.data?.action)return;
        if(!pending.has(route))pending.set(route,new Map());
        pending.get(route).set(m.request_id,{...m.data,seat:seats.get(route)});
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)seats.set(route,m.current_game.seat);
        if(m.ok && pending.get(route)?.has(m.request_id))accepted.push(pending.get(route).get(m.request_id));
        if(m.event==='room_snapshot' && m.current_game?.phase==='sheriff_speech'){
            if(!clocks.has(m.window_id))clocks.set(m.window_id,Date.now()+15000);
            route.send(JSON.stringify({...m,remaining_ms:Math.max(0,clocks.get(m.window_id)-Date.now())}));
            return false;
        }
        if(m.event==='calibration' && clocks.has(m.window_id))return false;
    });
    let stalled, nextWindow;
    await mockDecisions(context,async(v,route)=>{
        const body=route.request().postDataJSON();
        const speech=v.options.find(a=>a.channel==='game');
        if(v.clock.phase==='sheriff_signup'){
            const signup=v.options.find(a=>a.action==='sheriff_candidacy');
            if(signup)return move(signup,{choice:String(v.private.seat!==5)});
        }
        if(v.clock.phase!=='sheriff_speech')return skipNight(v) ?? mockMove(v);
        if(stalled && stalled.seat===v.private.seat && stalled.window!==v.clock.window){
            const withdraw=v.options.find(a=>a.action==='sheriff_candidacy' && a.standing.includes(false));
            if(withdraw){
                assert.equal(body.reasoning_effort,'low');
                assert.equal(body.thinking.type,'enabled');
                nextWindow=v.clock.window;
                return move(withdraw,{choice:'false'});
            }
        }
        if(!speech)return mockMove(v);
        if(!speeches.has(v.clock.window)){
            speeches.set(v.clock.window,{index:speeches.size,window:v.clock.window,seat:v.private.seat,modes:[]});
        }
        const attempt=speeches.get(v.clock.window);
        attempt.modes.push(body.thinking.type);
        if(attempt.index>3){await delay(500);return mockMove(v);}
        if(body.thinking.type==='disabled'){
            assert.deepEqual(body.tool_choice,{type:'function',function:{name:'choose_move'}});
            assert.deepEqual(v.options.map(o=>o.action),['game_chat']);
            if(attempt.index<2)return move(speech,{text:'补发 '+attempt.index});
        }else if(attempt.index===0){
            await route.fulfill({json:{id:'offline',model:body.model,created:1,choices:[{index:0,finish_reason:'stop',
                message:{role:'assistant',content:null,reasoning_content:'还在斟酌'}}]}});
            return;
        }else if(attempt.index===1)return move(speech,{text:' '});
        if(attempt.index===2)return move(speech,{text:' '});
        stalled=attempt;
        await late.promise;
        return move(speech,{text:'过期草稿'});
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-speech-'+n,{effort:'low'});
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    // Let actual passes and signup receipts close these windows; advancing a stale night snapshot can skip signup.
    await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor({timeout:45000});
    await host.locator('#tool-handle').click();
    await host.locator('#tool-ai').click();
    for(let i=0;i<120 && stalled?.modes.length!==2;i++)await delay(150);
    assert.equal(stalled?.modes.length,2,'both hung requests were dispatched');
    const row=botRow(host,stalled.seat).getByRole('status');
    await row.filter({hasText:/行动窗口已结束|请求超时/}).waitFor({timeout:12000});
    assert.doesNotMatch(await row.innerText(),/思考|排队/);
    const rejectedSpeech=[...speeches.values()][2];
    assert.ok(accepted.some(a=>a.window_id===rejectedSpeech.window && a.action==='end_speech'),
        'after two invalid drafts the speaker can still hand over in the same window');
    // Let the server close the window, then deliver both old drafts while the same candidate acts again.
    await server.advance();
    await host.waitForFunction(w=>document.querySelector('.live-phase')?.dataset.window!==w,stalled.window);
    late.resolve();
    const withdrew=()=>nextWindow && accepted.some(a=>a.seat===stalled.seat && a.action==='sheriff_candidacy' && a.standing===false && a.window_id===nextWindow);
    for(let i=0;i<120 && !withdrew();i++)await delay(50);
    assert.ok(withdrew(),'the same seat submitted a fresh low-reasoning action');
    for(const attempt of [...speeches.values()].slice(0,4)){
        assert.deepEqual(attempt.modes,['enabled','disabled']);
        const chat=accepted.filter(a=>a.window_id===attempt.window && a.action==='game_chat');
        assert.deepEqual(chat.map(a=>a.text),attempt.index>=2?[]:['补发 '+attempt.index]);
    }
    assert.ok(!accepted.some(a=>a.text==='过期草稿'));
});

test('a queued seat sees candidates who signed up before its first model call',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const first=Array.from({length:6},()=>Promise.withResolvers());
    const gates=Array.from({length:3},()=>Promise.withResolvers());
    const permits=Array.from({length:6},()=>Promise.withResolvers());
    const updated=Promise.withResolvers(), versions=new Map(), signupVersions=new Map();
    t.after(()=>[...gates,...permits].forEach(gate=>gate.resolve()));
    await forwardSocket(host,server.url,server.url,undefined,async (m,route)=>{
        if(m.event==='room_snapshot' && m.current_game?.phase==='sheriff_signup')signupVersions.set(route,m.version);
        if(m.event==='private_snapshot' && signupVersions.get(route)===m.version && m.current_game)await permits[m.current_game.seat].promise;
        if(m.event==='room_snapshot' && m.current_game?.candidates.includes(4))versions.set(route,m.version);
        if(m.event==='private_snapshot' && m.current_game?.seat===3 && versions.get(route)===m.version)updated.resolve();
    });
    await mockDecisions(context,async view=>{
        const signup=view.options.find(a=>a.action==='sheriff_candidacy');
        if(!signup)return skipNight(view) ?? mockMove(view);
        const seat=view.private.seat;
        first[seat].resolve(view);
        if(gates[seat])await gates[seat].promise;
        return move(signup,{choice:String(seat===4)});
    });
    for(let n=0;n<6;n++){
        await addSeat(host,n,'deepseek',n===4?'offline-independent':'offline-shared');
    }
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    // The signup is held by the private snapshot gates. Let night submissions open it on the server.
    await host.locator('.live-phase[data-phase="sheriff_signup"]').waitFor({timeout:45000});
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    for(let n=0;n<=4;n++){
        permits[n].resolve();
        if(n<3)await first[n].promise;
        if(n===3)await botRow(host,3).getByRole('status').filter({hasText:'排队'}).waitFor();
    }
    await updated.promise;
    await host.evaluate(()=>new Promise(requestAnimationFrame));
    gates[0].resolve();
    const request=await first[3].promise;
    assert.ok(request.public.candidates.includes(4),'the first paid prompt must include the signup received in the queue');
});

function discuss(v){
    const faction=v.options.find(a=>a.channel==='faction');
    const attack=v.options.find(a=>a.skill==='wolf_attack');
    const peers=raw(v).filter(e=>e.channel==='faction' && e.seat!==v.private.seat && e.window_id===v.clock.window);
    if(faction && v.discussionTargets){
        const targets=v.discussionTargets.filter(n=>n!==null && n!==v.private.seat && !v.private.mutual_wolves.includes(n));
        const proposal=peers.find(e=>e.text.startsWith('提议'));
        const reply=peers.find(e=>e.text.startsWith('改刀'));
        if(reply)return move(faction,{text:'接受'+reply.text});
        if(proposal)return move(faction,{text:'改刀 '+targets.at(-1)+' 号，先留前一位听发言。你先潜水，我看场上发言再决定站边。'});
        return move(faction,{text:'提议 '+targets[0]+' 号，先看这个刀口。白天我打算潜水，你怎么想？'});
    }
    if(attack){
        const advice=raw(v).filter(e=>e.channel==='faction' && e.window_id===v.clock.window).find(e=>e.text.startsWith('改刀'));
        if(advice) return move(attack,{targets:[Number(advice.text.match(/\d+/)[0])]});
    }
    return mockMove(v);
}
test('two wolves negotiate a different attack, and a campaigning AI withdraws after hearing the next candidate',{timeout:140000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), views=[];
    let firstSpeaker, secondSpeaker;
    const opening='我上警，希望大家核对我的判断（尤其是警上的发言）。';
    const challenge='我质疑第一位在 seq20 的判断，请解释。（私记：明天核对警徽票。）';
    let recallingWolf;
    await mockDecisions(context,async v=>{
        views.push(v); trace.lastActivity=Date.now();
        const opt=name=>v.options.find(o=>o.action===name);
        if(v.discussionTargets && v.clock.night===1 && recallingWolf===undefined && opt('recall')){
            recallingWolf=v.private.seat;
            return move(opt('recall'),{text:'窗口'+v.clock.window});
        }
        const candidacy=opt('sheriff_candidacy'), speech=v.options.find(a=>a.channel==='game');
        if(v.clock.phase==='sheriff_signup' && candidacy)return move(candidacy,{choice:String(v.private.seat<3)});
        if(v.clock.phase==='sheriff_vote' && opt('vote') && opt('recall') && !v.recallPage)
            return move(opt('recall'),{text:'警选'});
        if(v.clock.phase==='sheriff_speech'){
            if(firstSpeaker===undefined)firstSpeaker=v.public.speaker;
            if(speech && !raw(v).some(e=>e.channel==='game' && e.seat===v.private.seat && [opening,challenge].includes(e.text))){
                if(v.private.seat!==firstSpeaker)secondSpeaker??=v.private.seat;
                return move(speech,{text:v.private.seat===firstSpeaker ? opening : v.private.seat===secondSpeaker ? challenge : '我也想听解释。'});
            }
            if(v.private.seat===firstSpeaker && candidacy && raw(v).some(e=>e.text===challenge))return move(candidacy,{choice:'false'});
            if(opt('end_speech') && v.private.seat!==firstSpeaker)await delay(350);
        }
        return discuss(v);
    });
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-team-'+n%2);
    // Both rejected writes leave the original server opportunity open for the same seat.
    await host.evaluate(()=>{
        const send=WebSocket.prototype.send;
        let rejectedReply=false, rejectedDecline=false;
        WebSocket.prototype.send=function(payload){
            const request=JSON.parse(payload);
            if(!rejectedReply && request.data?.action==='game_chat' && request.data.text.startsWith('改刀')){
                rejectedReply=true;
                request.data.text='';
            }else if(!rejectedDecline && request.data?.action==='sheriff_candidacy' && request.data.standing===false){
                rejectedDecline=true;
                request.data.standing='invalid';
            }else{
                return send.call(this,payload);
            }
            if(rejectedReply && rejectedDecline)WebSocket.prototype.send=send;
            return send.call(this,JSON.stringify(request));
        };
    });
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await host.locator('.live-phase').waitFor();
    assert.equal(await finishBoard(host,server,trace,()=>trace.step==='wolves' && trace.night===1 &&
        Date.now()-trace.lastWindow<14500 && trace.accepted.filter(a=>a.window_id===trace.window && a.skill==='wolf_attack').length<2),'victory');
    const log=trace.accepted;
    assert.ok(views.some(v=>v.recalledSnapshots?.some(frame=>frame.removed?.includes(firstSpeaker))),
        'a voter can recall the observed candidate removal in the same campaign');
    assert.ok(views.some(v=>v.private.seat===recallingWolf && v.clock.night===1 && v.discussionTargets && v.recalled?.length),
        'the wolf can use the recalled history to speak before casting its ballot');
    const nightTalk = views.find(v => v.discussionTargets?.length && v.options.some(a => a.channel === 'faction'));
    assert.match(nightTalk.task, /候选刀口和依据/);
    assert.match(nightTalk.options.find(a => a.channel === 'faction').task, /只谈刀口.*白天.*调整/);
    assert.ok(nightTalk.wolfTactics.some(tactic => tactic.includes('冲锋')));
    assert.ok(views.filter(v => v.private.faction !== 2).every(v => !v.wolfTactics));
    for(const [speaker,text] of [[firstSpeaker,opening],[secondSpeaker,challenge]]){
        assert.equal(log.filter(a=>a.action==='game_chat' && a.text===text).length,1);
        assert.ok(views.some(v=>v.private.seat!==speaker && raw(v).some(e=>e.channel==='game' && e.text===text)));
    }
    const speechView=views.find(v=>v.options.some(o=>o.channel==='game'));
    assert.match(speechView.evidenceGuide,/仅用于本人回查/);
    // The receipt search keyword is quoted so the model can recall it verbatim.
    assert.doesNotMatch(speechView.evidenceGuide.replace('「受赠」','受赠'),/\d+\s*号|「[^」]+」/);
    assert.match(speechView.options.find(o=>o.channel==='game').task,/频道里的玩家/);
    const eligible=[...trace.electionVoters].map(([window,seats])=>({window,seats:[...seats]}));
    assert.equal(verifyCampaign(log,eligible).withdrawn,firstSpeaker);
    const signup=log.filter(a=>a.phase==='sheriff_signup' && a.standing);
    assert.deepEqual([...new Set(signup.map(a=>a.seat))].sort(),[0,1,2]);
    const declined=trace.rejected.find(a=>a.action==='sheriff_candidacy' && a.standing==='invalid');
    assert.ok(declined && log.some(a=>a.action===declined.action && a.seat===declined.seat &&
        a.window_id===declined.window_id && a.standing===false),'the rejected declaration can be corrected before signup closes');
    const withdrawal=log.find(a=>a.phase==='sheriff_speech' && a.seat===firstSpeaker && a.standing===false);
    assert.ok(withdrawal && log.some(a=>a.seat===firstSpeaker && a.phase==='sheriff_speech' && a.action==='end_speech'));
    assert.ok(views.some(v=>v.clock.phase==='sheriff_vote' && !v.public.candidates.includes(firstSpeaker) && v.options.some(a=>a.action==='vote')));
    assert.ok(!views.some(v=>v.clock.phase==='sheriff_vote' && v.private.seat===firstSpeaker && v.options.some(a=>a.action==='vote')));
    const first=log.find(a=>a.text?.startsWith('提议')), response=log.find(a=>a.text?.startsWith('改刀'));
    assert.ok(first && response && first.seat!==response.seat && first.window_id===response.window_id,
        JSON.stringify(views.filter(v=>v.clock.step==='wolves' && v.private.role==='werewolf' && v.clock.night===1).map(v=>({
            seat:v.private.seat,remaining:v.clock.remainingMs,seen:raw(v).filter(e=>e.channel==='faction').map(e=>e.text),choices:v.options.map(a=>a.key),targets:v.discussionTargets}))));
    assert.notEqual(first.text.match(/\d+/)[0],response.text.match(/\d+/)[0]);
    assert.ok(trace.rejected.some(a=>a.action==='game_chat' && a.window_id===response.window_id &&
        a.seat===response.seat && a.text===''),'the same wolf can correct its rejected reply to the same proposal');
    assert.ok(views.some(v=>v.private.seat===response.seat && raw(v).some(e=>e.text===first.text)));
    assert.ok(views.some(v=>v.private.seat===first.seat && raw(v).some(e=>e.text===response.text)));
    const attacks=log.filter(a=>a.window_id===first.window_id && a.skill==='wolf_attack');
    assert.equal(new Set(attacks.map(a=>a.seat)).size,2);
    assert.ok(log.indexOf(first)<log.indexOf(response) && attacks.every(a=>log.indexOf(response)<log.indexOf(a)));
    assert.ok(attacks.every(a=>a.targets[0]===Number(response.text.match(/\d+/)[0])));
    for(const v of views.filter(v=>v.private.faction!==2)) assert.ok(!JSON.stringify(v).includes(first.text) && !JSON.stringify(v).includes(response.text));
    assert.equal(await host.locator('[data-chat-tab="faction"]').count(),0);
});

test('a human wolf receives the AI response and the AI casts its own attack without a further reply',{timeout:360000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), sampled=[];
    const message='提议 2 号，我想商量今晚的刀口。';
    await mockDecisions(context,v=>{
        trace.lastActivity=Date.now();
        const faction=v.options.find(a=>a.channel==='faction');
        if(v.private.role==='werewolf')sampled.push([v.clock.step,v.options.map(o=>o.key),raw(v).filter(e=>e.channel==='faction').map(e=>e.text)]);
        if(faction && raw(v).some(e=>e.text===message))return move(faction,{text:'收到你对 2 号的提议，我会独立投刀。'});
        return mockMove(v);
    });
    const host=await selectDeal(context,origin,server,trace,{spectate:false,sheriff:false,credentials:()=>({provider:'deepseek',key:'fake-room-key'}),accept:roles=>roles.get(0)==='werewolf'});
    for(let i=0;i<10 && !await host.locator('[data-chat-tab="faction"]').count();i++){await server.advance();await delay(100);}
    await host.locator('[data-chat-tab="faction"]').click();
    await host.getByLabel('发言内容').fill(message);await button(host,'发送发言').click();
    try {await host.locator('.chat-history').getByText('收到你对 2 号的提议，我会独立投刀。',{exact:true}).waitFor();}
    catch {throw new Error('Human/AI transcript '+JSON.stringify({sampled,accepted:trace.accepted}));}
    for(let i=0;i<100 && !trace.accepted.some(a=>a.skill==='wolf_attack');i++)await delay(80);
    const cast=trace.accepted.find(a=>a.skill==='wolf_attack');
    assert.ok(cast && cast.seat!==0 && cast.targets.length===1);
    assert.equal(trace.accepted.filter(a=>a.text==='收到你对 2 号的提议，我会独立投刀。').length,1);
});

for (const timing of ['stalled','late','calibrated','unavailable']) test({
    late:'a successful wolf draft delivered after the discussion cutoff is discarded before voting',
    stalled:'a stalled wolf discussion leaves time for both seats to submit their attacks',
    calibrated:'a shorter clock calibration interrupts a stalled discussion in time to vote',
    unavailable:'a failed optional wolf discussion leaves both wolves able to cast their ballots',
}[timing],{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    let wolfWindow, discussionMs, calibratedDeadline;
    const hands=new Map();
    const drafts=[];
    const hold=Promise.withResolvers();
    t.after(()=>hold.resolve());
    const attacks=new Map(), sent=new Map();
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(m.data?.action==='use_skill')sent.set(route,m);
        if(m.data?.action==='game_chat' && m.data.text==='逾期讨论草稿')drafts.push(m.data);
    },(m,route)=>{
        const request=sent.get(route);
        if(m.ok && request && m.request_id===request.request_id)attacks.set(route,request.data.window_id);
        if(m.event==='room_snapshot' && m.current_game?.night_step==='wolves'){
            const remaining=calibratedDeadline===undefined ? (timing==='calibrated'?60000:12000) : Math.max(0,calibratedDeadline-performance.now());
            route.send(JSON.stringify({...m,remaining_ms:Math.floor(remaining)}));return false;
        }
        if(m.event==='private_snapshot')hands.set(route,m);
        if(m.event==='calibration')return false;
    });
    await mockDecisions(context,async (v,route)=>{
        if(v.discussionTargets){
            wolfWindow=v.clock.window;
            discussionMs=v.clock.remainingMs;
            if(timing==='unavailable'){
                await route.fulfill({status:503,json:{error:{message:'temporarily unavailable'}}});
                return;
            }
            await hold.promise;
            return move(v.options.find(a=>a.channel==='faction'),{text:'逾期讨论草稿'});
        }
        if(v.clock.step==='wolves'){
            const attack=v.options.find(a=>a.skill==='wolf_attack');
            if(attack)return move(attack,{targets:attack.candidates.slice(0,1)});
        }
        return mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-slow-chat-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    for(let n=0;n<30 && wolfWindow===undefined;n++){
        if(trace.step!=='wolves')await server.advance();
        await delay(180);
    }
    assert.ok(wolfWindow);
    if(timing==='calibrated'){
        assert.ok(discussionMs>10000);
        calibratedDeadline=performance.now()+6500;
        for(const [socket,hand] of hands)if(hand.window_id===wolfWindow)
            socket.send(JSON.stringify({...hand,event:'calibration',remaining_ms:6500}));
    }else assert.ok(discussionMs>0 && discussionMs<=6000,'the model sees only its share of the 12-second window');
    if(timing==='late'){
        // Advance the page's monotonic clock while its real timers and the model Worker are still pending.
        await host.evaluate(()=>{
            const now=performance.now.bind(performance);
            performance.now=()=>now()+6500;
        });
        hold.resolve();
        await host.waitForFunction(async()=>{
            const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
            const decisions=await new Promise(ok=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);});
            db.close();
            return decisions.some(e=>e.result.ok && e.result.move.text==='逾期讨论草稿' && e.outcome==='已过期');
        });
    }
    const ballots=()=>[...attacks.values()].filter(id=>id===wolfWindow).length;
    for(let n=0;n<220 && ballots()<2;n++)await delay(50);
    assert.equal(ballots(),2);
    hold.resolve();
    assert.deepEqual(drafts,[]);
});

test('a wolf can replace an accepted night target that leaves during the same window',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context);
    const hold=Promise.withResolvers();
    let recalled;
    t.after(()=>hold.resolve());
    await mockDecisions(context,async view=>{
        if(view.discussionTargets)return move(view.options.find(a=>a.action==='wait'));
        const attack=view.options.find(a=>a.skill==='wolf_attack');
        if(!attack)return mockMove(view);
        if(view.private.seat>Math.min(...view.private.mutual_wolves)){
            await hold.promise;
            const recall=view.options.find(a=>a.action==='recall');
            if(recall && !view.recalledSnapshots)return move(recall,{text:'窗口'+view.clock.window});
            recalled=view.recalledSnapshots;
        }
        const target=attack.candidates.find(n=>n!==view.private.seat && !view.private.mutual_wolves.includes(n));
        return move(attack,{targets:[target]});
    });
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-departure-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await host.locator('.live-phase').waitFor();
    const attacks=()=>trace.accepted.filter(a=>a.skill==='wolf_attack');
    for(let i=0;i<160 && !attacks().length;i++)await delay(100);
    const [first]=attacks();
    assert.ok(first,'one wolf attacked while its teammate was still thinking');
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await openSeat(host,first.targets[0]);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    await host.getByText('已退出房间',{exact:true}).waitFor();
    for(let i=0;i<120 && attacks().length<2;i++)await delay(60);
    const [,replacement]=attacks();
    assert.ok(replacement,'the server reopened the original skill after the target left');
    assert.deepEqual([replacement.seat,replacement.window_id,replacement.skill_instance_id],
        [first.seat,first.window_id,first.skill_instance_id]);
    assert.notDeepEqual(replacement.targets,first.targets);
    hold.resolve();
    for(let i=0;i<120 && !recalled;i++)await delay(60);
    assert.ok(recalled?.some(frame=>frame.wolfVotes?.some(v=>v.seat===first.seat && v.target===first.targets[0])),
        'the teammate can recall the original private ballot after the target has left');
    assert.ok(recalled.some(frame=>frame.wolfVotes?.some(v=>v.seat===first.seat && v.target===replacement.targets[0])));
    assert.deepEqual(trace.rejected,[]);
});

for(const fault of ['authentication','parameters']) test('rate limit, delayed seats and '+fault+' recovery in one window',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), calls=new Set();
    const slow=Promise.withResolvers(), first=Promise.withResolvers();
    t.after(()=>{slow.resolve();first.resolve();});
    let limited=false,invalid=false,window, badRequests=0;
    await mockDecisions(context,async(v,route)=>{
        const signup=v.options.find(a=>a.action==='sheriff_candidacy');
        if(v.clock.phase!=='sheriff_signup' || !signup)return mockMove(v);
        window=v.clock.window;calls.add(v.private.seat);
        if(v.private.seat===1)await slow.promise;
        if(v.private.seat===0)await first.promise;
        if(v.private.seat===3 && !invalid){invalid=true;return move(signup,{choice:'out-of-range'});}
        if(v.private.seat===4 && !limited){
            limited=true;
            await route.fulfill({status:429,headers:{'Retry-After':'1'},json:{error:{message:'offline limit'}}}).catch(()=>{});
            return;
        }
        if(v.private.seat===5 && await route.request().headerValue('authorization')!=='Bearer offline-corrected'){
            badRequests++;
            const status=fault==='authentication' ? 401 : badRequests===1 ? 400 : 422;
            await route.fulfill({status,json:{error:{message:'offline model configuration failure'}}});
            return;
        }
        return move(signup,{choice:'true'});
    });
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-fault-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await host.locator('.live-phase').waitFor();
    for(let i=0;i<30 && !await host.locator('.live-phase[data-phase="sheriff_signup"]').count();i++){
        await server.advance();await delay(180);
    }
    const accepted=seat=>trace.accepted.some(a=>a.seat===seat && a.window_id===window && a.action==='sheriff_candidacy');
    for(let i=0;i<180 && !(limited && calls.has(0) && calls.has(1) && accepted(2) && accepted(3) && accepted(4));i++)await delay(45);
    assert.ok(limited && invalid && calls.has(0) && calls.has(1) && accepted(2) && accepted(3) && accepted(4),
        JSON.stringify({limited,calls:[...calls],window,signups:trace.accepted.filter(a=>a.phase==='sheriff_signup')}));
    assert.equal(accepted(0),false);
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    await button(botRow(host,5),'重试模型连接').waitFor();
    assert.equal(badRequests,fault==='authentication'?1:2);
    await button(botRow(host,5),'编辑配置').click();
    await host.getByLabel('模型 API Key').fill('offline-corrected');
    await button(host,'保存配置').click();
    await host.getByText('已添加到本页',{exact:true}).waitFor();
    await tab(host,'房间调度').click();
    await button(botRow(host,5),'重试模型连接').click();
    for(let i=0;i<100 && !accepted(5);i++)await delay(40);
    assert.ok(accepted(5),'the original seat submitted in the original window using the corrected key');
    first.resolve();
    for(let i=0;i<80 && !accepted(0);i++)await delay(40);
    assert.ok(accepted(0),'delayed first request can submit after a later one');
    await server.advance();
    await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window!==id,window);
    slow.resolve();await delay(350);
    assert.ok(![...trace.accepted,...trace.rejected].some(a=>a.seat===1 && a.window_id===window && a.action==='sheriff_candidacy'),'Late response never produced a game write');
    assert.ok(!trace.rejected.some(a=>a.seat===3 && a.action==='sheriff_candidacy'),'Malformed standing was corrected locally');
});

test('a reconnected voter corrects a definitively rejected replay in the same window',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const seats=new Map(), attempts=[], accepted=[];
    let voter, window, finalRequest;
    await forwardSocket(host,server.url,server.url,(m,route,upstream)=>{
        if(m.data?.action!=='vote')return;
        const seat=seats.get(route);
        voter??=seat;
        if(seat!==voter)return;
        window??=m.data.window_id;
        if(m.data.window_id!==window)return;
        attempts.push(m.data);
        if(attempts.length===1){upstream.close();return false;}
        if(attempts.length===2){
            route.send(JSON.stringify({op:m.op,request_id:m.request_id,ok:false,error:'invalid_target'}));
            return false;
        }
        finalRequest=m.request_id;
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)seats.set(route,m.current_game.seat);
        if(m.ok && m.request_id===finalRequest && seats.get(route)===voter)accepted.push(m);
    });
    await mockDecisions(context,v=>{
        const vote=v.options.find(a=>a.action==='vote');
        if(vote)return move(vote,{targets:[vote.candidates.filter(n=>n!==null)[v.private.seat===voter && attempts.length>=2 ? 1 : 0]]});
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-voter-'+n);
    await button(host,'关闭侧栏').click();
    await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="sheriff_vote"]').waitFor({timeout:45000});
    for(let n=0;n<160 && !accepted.length;n++)await delay(50);
    assert.equal(attempts.length,3,'the seat must receive a fresh choice after the reconnect replay is rejected');
    assert.deepEqual(attempts[1],attempts[0],'automatic verification replays the original command once');
    assert.ok(BigInt(attempts[2].sequence)>BigInt(attempts[1].sequence));
    assert.notEqual(attempts[2].target,attempts[1].target);
    assert.equal(accepted.length,1);
});

test('an in-flight AI rechecks new evidence and promptly releases a withdrawn invitation in the same window',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const sockets=new Map(), writes=[], withdrawnWrites=[], views=[];
    const resume=Promise.withResolvers(), withdrawn=Promise.withResolvers();
    const invitation={action:'decision',decision_id:'55',choices:['accept','reject'],candidates:[],min_targets:0,max_targets:0};
    t.after(()=>{resume.resolve();withdrawn.resolve();});
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(m.data?.action==='sheriff_candidacy' && sockets.get(route)?.hand?.current_game?.seat===0)writes.push(m.data.standing);
        if(m.data?.action==='decision' && m.data.decision_id===invitation.decision_id)withdrawnWrites.push(m.data);
    },(m,route)=>{
        const data=sockets.get(route) ?? {};
        if(m.event==='room_snapshot')data.room=m;
        if(m.event==='private_snapshot')data.hand=m;
        sockets.set(route,data);
    });
    await mockDecisions(context,async v=>{
        const option=v.options.find(a=>a.action==='sheriff_candidacy');
        if(v.clock.phase!=='sheriff_signup' || !option)return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==0)return;
        views.push(v);
        if(views.length===1){await resume.promise;return move(option,{choice:'false'});}
        const pending=v.options.find(a=>a.decision_id===invitation.decision_id);
        if(pending){await withdrawn.promise;return move(pending,{choice:'accept'});}
        const recall=v.options.find(a=>a.action==='recall');
        if(recall && !v.recallPage)return move(recall,{text:'3号'});
        if(recall && v.recallPage.query==='3号')return move(recall,{text:v.recallPage.hasEarlier?'更早':'窗口'+v.clock.window});
        return move(option,{choice:'true'});
    });
    for(let n=0;n<6;n++){
        await addSeat(host,n,'deepseek','offline-evidence-'+n);
    }
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await host.locator('.live-phase').waitFor();
    await host.locator('.live-phase[data-phase="sheriff_signup"]').waitFor({timeout:45000});
    for(let n=0;n<100 && !views.length;n++)await delay(40);
    assert.equal(views.length,1);
    const [socket,{room,hand}]=[...sockets].find(([,s])=>s.hand?.current_game?.seat===0);
    const version=String(BigInt(room.version)+1n);
    // Deliver a fixed public-state replay over this seat's normal browser transport.
    const changedRoom={...room,version,current_game:{...room.current_game,sheriff:null,badge_discarded:true,bear_roared:true}};
    const group={action:'game_chat',channel:'collaboration',decision_id:'56'};
    const changedHand={...hand,version,chat:{...hand.chat,collaboration:'write'},actions:[...hand.actions,group]};
    socket.send(JSON.stringify(changedRoom));
    socket.send(JSON.stringify({...changedHand,actions:[...changedHand.actions,invitation]}));
    const privateSeq=String(BigInt(hand.private_seq)+1n);
    const recovered={room_id:room.room_id,game_id:room.game_id,window_id:room.window_id,version,public_seq:room.public_seq,
        stream:'private',private_stream_id:hand.private_stream_id,water:privateSeq,truncated:false,
        events:[{event:'chat',seq:privateSeq,window_id:room.window_id,sender:'77',channel:'collaboration',decision_id:group.decision_id,text:'补发的协作提议'}]};
    for(const event of ['sync_batch','event_batch'])socket.send(JSON.stringify({...recovered,event}));
    const events=[{event:'window_opened',window_id:room.window_id,phase:'sheriff_signup'},
        ...Array.from({length:28},(_,i)=>({event:'chat',channel:'game',seat:3,window_id:room.window_id,text:'公开发言 '+i})),
        {event:'host_changed',user_id:room.current_game.participants.find(p=>p.seat===3).user_id},
        {event:'death',seat:3},{event:'card_revealed',seat:3,role:'seer'},
        {event:'public_skill_used',window_id:room.window_id,skill:'shoot',actor:4,targets:[3]}]
        .map((event,i)=>({...event,seq:String(BigInt(room.public_seq)+BigInt(i+1))}));
    const seq=events.at(-1).seq;
    socket.send(JSON.stringify({event:'event_batch',room_id:room.room_id,game_id:room.game_id,window_id:room.window_id,version,
        remaining_ms:room.remaining_ms,public_seq:seq,stream:'public',water:seq,truncated:false,events}));
    await host.waitForFunction(async seq=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        const rows=await new Promise(ok=>{const r=db.transaction('events').objectStore('events').getAll();r.onsuccess=()=>ok(r.result);});
        db.close();return rows.some(e=>e.seq===seq && e.event==='public_skill_used' && e.skill==='shoot');
    },seq);
    resume.resolve();
    for(let n=0;n<120 && !views.some(v=>v.options.some(a=>a.decision_id===invitation.decision_id));n++)await delay(40);
    assert.ok(views.some(v=>v.options.some(a=>a.decision_id===invitation.decision_id)));
    const revoked=String(BigInt(version)+1n);
    socket.send(JSON.stringify({...changedRoom,version:revoked,public_seq:seq}));
    socket.send(JSON.stringify({...changedHand,version:revoked,public_seq:seq,private_seq:privateSeq}));
    for(let n=0;n<160 && !writes.length;n++)await delay(40);
    assert.deepEqual(writes,[true]);
    assert.ok(views.some(v=>v.recallPage?.query==='3号' && v.recallPage.hasEarlier && v.recalled.length===24));
    assert.ok(views.some(v=>v.recallPage?.query==='3号' && v.recalled.some(r=>r.event.text==='公开发言 0')));
    assert.ok(views.some(v=>v.recallPage?.query==='3号' && v.recalled.some(r=>
        r.event.event==='host_changed' && v.roster.some(p=>p.user_id===r.event.user_id && p.seat===r.event.seat))));
    assert.ok(views.some(v=>v.recallPage?.query==='窗口'+room.window_id &&
        ['death','card_revealed'].every(type=>v.recalled.some(r=>r.event.event===type && r.event.observed_window===room.window_id))));
    assert.ok(views.every(v=>v.roster.every(p=>typeof p.user_id==='string')));
    withdrawn.resolve();
    await delay(200);
    assert.deepEqual(withdrawnWrites,[]);
    const replayed=views.filter(v=>raw(v).some(e=>e.text==='补发的协作提议'));
    assert.ok(replayed.length);
    assert.ok(replayed.every(v=>!v.options.some(a=>a.decision_id===group.decision_id)),'a repeated sync message cannot invite another reply');
    assert.ok(views.slice(1).some(v=>v.clock.window===views[0].clock.window && v.public.badgeDiscarded && v.public.bearRoared &&
        raw(v).some(e=>e.seq===seq && e.skill==='shoot')));
});

test('a blocked recording upgrade, a late speech echo, a spectator join and a shortened clock still allow real speech and ballot writes',{timeout:100000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const blocker=await context.newPage(); await blocker.goto(origin);
    await blocker.evaluate(()=>new Promise((resolve,reject)=>{
        const request=indexedDB.open('lycan-game-recordings',1);
        request.onsuccess=()=>{window.heldRecording=request.result; resolve();};
        request.onerror=()=>reject(request.error);
    }));
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const line='我已经发言，请核对回显。';
    const hands=new Map(), requests=new Map(), accepted=[], held=[];
    const voteGate=Promise.withResolvers(), spectatorSeen=Promise.withResolvers();
    t.after(()=>voteGate.resolve());
    let speaker, speechWindow, speakerRoute, voter, calibratedRoute, calibratedWindow, voteDeadline;
    let voteCalls=0, released=false, speechCalls=0, endCalls=0, speechWrites=0;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(m.data?.text===line){speakerRoute=route;speechWrites++;}
        if(route===speakerRoute && !released && m.op==='room_snapshot'){
            route.send(JSON.stringify({ok:false,op:m.op,request_id:m.request_id,error:'invalid_reply'}));
            return false;
        }
        if(!requests.has(route))requests.set(route,new Map());
        if(m.data?.action)requests.get(route).set(m.request_id,m.data);
    },(m,route)=>{
        if(m.event==='private_snapshot')hands.set(route,m);
        const seat=hands.get(route)?.current_game?.seat;
        if(route===calibratedRoute && m.window_id===calibratedWindow && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:Math.max(0,voteDeadline-Date.now())}));return false;
        }
        if(m.event==='event_batch' && route===speakerRoute && !released && m.events.some(e=>e.text===line)){
            held.push(m);return false;
        }
        if(voter!==undefined && seat===voter && m.events?.some(e=>e.event==='member_joined'))spectatorSeen.resolve();
        const write=requests.get(route)?.get(m.request_id);
        if(m.ok && write){
            accepted.push({...write,seat});
            if(write.text===line && !released){
                route.send(JSON.stringify({...m,ok:false,error:'timeout'}));return false;
            }
        }
    });
    await mockDecisions(context,async(v,route)=>{
        const opt=name=>v.options.find(a=>a.action===name);
        if(v.clock.phase==='sheriff_signup')return move(opt('sheriff_candidacy'),{choice:String(v.private.seat<3)});
        if(v.clock.phase==='sheriff_speech' && v.private.seat===v.public.speaker){
            speechWindow??=v.clock.window;
            if(speechWindow===v.clock.window){
                speaker=v.private.seat;
                assert.equal(v.historyGap,true);
                const chat=v.options.find(a=>a.channel==='game');
                if(chat ? ++speechCalls===1 : ++endCalls===1){
                    await route.fulfill({status:503,json:{error:{message:'offline temporary failure'}}});return;
                }
                return chat ? move(chat,{text:line}) : move(opt('end_speech'));
            }
        }
        if(v.clock.phase==='sheriff_vote' && opt('vote')){
            voter??=v.private.seat;
            if(v.private.seat===voter){
                voteCalls++;
                if(voteCalls===1)assert.ok(opt('recall'),'the in-flight ballot was offered a history lookup');
                await voteGate.promise;
            }
            return move(opt('vote'),{targets:opt('vote').candidates.slice(0,1)});
        }
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-receipt-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase[data-phase="sheriff_speech"]').waitFor({timeout:40000});
    for(let n=0;n<120 && !held.length;n++)await delay(50);
    assert.equal(held.length,1);
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    const row=await openSeat(host,speaker);
    await row.locator('[data-submit-state="unknown"]').waitFor();
    assert.equal(endCalls,0);
    released=true;speakerRoute.send(JSON.stringify(held[0]));
    for(let n=0;n<150 && !accepted.some(a=>a.action==='end_speech' && a.window_id===speechWindow);n++)await delay(50);
    assert.deepEqual([speechCalls,endCalls,speechWrites,accepted.filter(a=>a.text===line).length],[2,2,1,1]);
    assert.ok(accepted.some(a=>a.action==='end_speech' && a.window_id===speechWindow && a.seat===speaker));
    for(let n=0;n<180 && voter===undefined;n++)await delay(50);
    assert.ok(voter!==undefined);
    const observer=await player(context,origin,server.url,'新旁观');
    await enter(observer,await host.locator('.live-table').getAttribute('data-room'));
    await spectatorSeen.promise;
    const [socket,hand]=[...hands].find(([,h])=>h.current_game?.seat===voter);
    calibratedRoute=socket; calibratedWindow=hand.window_id; voteDeadline=Date.now()+4000;
    socket.send(JSON.stringify({...hand,event:'calibration',remaining_ms:4000}));
    await delay(200);
    voteGate.resolve();
    for(let n=0;n<100 && !accepted.some(a=>a.action==='vote' && a.seat===voter);n++)await delay(50);
    assert.equal(voteCalls,1);
    assert.equal(accepted.filter(a=>a.action==='vote' && a.seat===voter).length,1);
});

test('one hosted helper answers two real invitations and surviving wolves open the next discussion',{timeout:120000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await button(host,'关闭侧栏').click();await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    for(const [name,count] of Object.entries({狼人:3,平民:1,觉醒女巫:2,预言家:0,猎人:0,愚者:0,女巫:0}))
        await host.getByRole('spinbutton',{name,exact:true}).fill(String(count));
    await button(host,'应用配牌与房规').click();await host.locator('[data-preset="custom"]').waitFor();
    await button(host,'关闭配置').click();await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
    const roles=new Map(), hands=new Map(), pending=new Map(), accepted=[], discussions=[];
    let nightTwo, previousLeader, helper, droppedDecision;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(!pending.has(route))pending.set(route,new Map());
        const hand=hands.get(route);
        if(m.data?.action && hand?.current_game){
            const offered=hand.actions.find(a=>a.skill_instance_id===m.data.skill_instance_id && a.action===m.data.action);
            pending.get(route).set(m.request_id,{...m.data,seat:hand.current_game.seat,skill:offered?.skill});
        }
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game){
            hands.set(route,m);roles.set(m.current_game.seat,m.current_game.role);
        }
        if(m.event==='room_snapshot' && m.current_game?.night===2 && m.current_game.night_step==='wolves'){
            nightTwo=m.window_id;route.send(JSON.stringify({...m,remaining_ms:12000}));return false;
        }
        if(nightTwo && m.event==='calibration' && m.window_id===nightTwo)return false;
        const action=pending.get(route)?.get(m.request_id);
        if(m.ok && action){
            accepted.push(action);
            if(action.action==='decision' && action.seat===helper && droppedDecision===undefined){
                droppedDecision=action.decision_id;
                route.send(JSON.stringify({...m,ok:false,error:'timeout'}));return false;
            }
        }
    });
    await mockDecisions(context,async v=>{
        const option=name=>v.options.find(a=>a.action===name);
        const poison=v.options.find(a=>a.skill==='cooperative_poison');
        if(v.clock.night===1 && poison){
            previousLeader=Math.min(...[...roles].filter(([,role])=>role==='werewolf').map(([seat])=>seat));
            helper=[...roles].find(([,role])=>role==='villager')[0];
            return move(poison,{targets:[previousLeader],helpers:[helper]});
        }
        if(v.clock.phase==='collaboration' && option('decision'))return move(option('decision'),{choice:'accept'});
        if(v.clock.step==='wolves' && v.clock.night===2){
            if(v.discussionTargets){
                discussions.push(v);
                return move(v.options.find(a=>a.channel==='faction'),{text:'我们两个仍在场，先看今晚的目标。'});
            }
            const attack=v.options.find(a=>a.skill==='wolf_attack');
            if(attack)return move(attack,{targets:[helper]});
        }
        if(v.clock.phase==='exile_vote' && option('vote'))return move(option('vote'),{targets:[]});
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-coop-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    const answers=()=>accepted.filter(a=>a.action==='decision' && a.seat===helper && a.choice==='accept');
    for(let n=0;n<280 && answers().length<2;n++)await delay(100);
    assert.equal(new Set(answers().map(a=>a.decision_id)).size,2);
    assert.equal(answers().length,2);
    assert.equal(droppedDecision,answers()[0].decision_id);
    // Advance announcement-only windows, preserving every action in the short second wolf window.
    for(let n=0;n<150 && !nightTwo;n++){
        const phase=await host.locator('.live-phase').getAttribute('data-phase');
        if(['dawn','last_words'].includes(phase))await server.advance();
        await delay(100);
    }
    const attacks=()=>accepted.filter(a=>a.skill==='wolf_attack' && a.window_id===nightTwo);
    for(let n=0;n<150 && attacks().length<2;n++)await delay(100);
    const survivors=[...roles].filter(([seat,role])=>role==='werewolf' && seat!==previousLeader).map(([seat])=>seat);
    assert.equal(discussions[0]?.private.seat,Math.min(...survivors));
    assert.ok(discussions[0].roster.some(p=>p.seat===previousLeader && !p.alive));
    assert.deepEqual(attacks().map(a=>a.seat).sort(),survivors.sort());
});

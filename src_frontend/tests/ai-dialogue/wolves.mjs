import assert from 'node:assert/strict';
import test from 'node:test';
import {LISTEN_COOLDOWN_MS} from '../../src/ai/budget.ts';
import {gameServer,readGameWindow} from '../game-server.mjs';
import {openReleaseBrowser} from '../release-browser.mjs';
import {button,forwardSocket,openChat} from '../room-browser.mjs';
import {verifyCampaign} from '../election-evidence.mjs';
import {addSeat,botRow,finishBoard,hostedRoom,mockDecisions,mockMove,selectDeal,tab,watchRoom} from '../hosted-room.mjs';
import {forwardWithReceipts,holdNoteReceipt,waitForDecision,delay,move,raw,lastRecall,skipNight} from '../fixtures/ai-dialogue.mjs';

test('a confirmed pass cannot repeat a wolf attack or start a silent discussion while the board lags',{timeout:45000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const views=[];
    let actor,windowId,passSocket;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(route===passSocket && m.event)return false;
    },(m,route)=>{if(m.data?.action==='pass' && m.data.window_id===windowId)passSocket=route;});
    await mockDecisions(context,v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(actor===undefined && attack){actor=v.private.seat;windowId=v.clock.window;}
        if(v.clock.window!==windowId)return skipNight(v) ?? mockMove(v);
        if(v.private.seat!==actor)return;
        views.push(v);
        return views.length===1 ? {tool:'pass',args:{}} : {tool:'wait',args:{}};
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-pass-lag-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    for(let n=0;n<120 && !passSocket;n++)await delay(40);
    await waitForDecision(host,{window:windowId,seat:actor,tool:'pass',state:'success'});
    await delay(200);
    assert.equal(views.length,1);
    assert.deepEqual(accepted.filter(a=>a.seat===actor && a.window_id===windowId).map(a=>a.action),['pass']);
});

test('a wolf can correct the second private message after passing without a new peer message',{timeout:45000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t), trace=watchRoom(context);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const chat=text=>({tool:'faction_chat',args:{text}});
    const prompts=[];
    let actor,windowId;
    await mockDecisions(context,v=>{
        if(v.clock.step!=='wolves')return skipNight(v) ?? mockMove(v);
        if(v.options.some(a=>a.skill==='wolf_attack'))actor??=v.private.seat;
        if(v.private.seat!==actor)return; // Keep the packmate silent and the window open.
        windowId=v.clock.window;
        prompts.push(v);
        if(prompts.length===1)return [chat('今晚我放弃。'),chat('   '),{tool:'pass',args:{}}];
        return chat('补充我的理由。');
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-chat-correction-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    const writes=()=>trace.accepted.filter(a=>a.seat===actor && a.window_id===windowId);
    for(let i=0;i<150 && writes().length<3;i++)await delay(40);
    assert.equal(prompts.length,2);
    assert.deepEqual(prompts[1].feedback.steps.map(s=>s.state),['success','failed','success']);
    assert.equal(prompts[1].batchesRemaining.faction_chat,1);
    assert.deepEqual(writes().map(a=>a.text ?? a.action),['今晚我放弃。','pass','补充我的理由。']);
});

function discuss(v){
    const faction=v.options.find(a=>a.channel==='faction');
    const attack=v.options.find(a=>a.skill==='wolf_attack');
    const peers=raw(v).filter(e=>e.channel==='faction' && e.seat!==v.private.seat && e.window_id===v.clock.window);
    const rejected=v.feedback?.steps?.find(s=>s.tool==='faction_chat' && s.state==='failed');
    if(faction && rejected && v.feedback.window===v.clock.window)return move(faction,rejected.args);
    if(faction && attack){
        const targets=attack.candidates.filter(n=>n!==null && n!==v.private.seat && !v.private.mutual_wolves.includes(n));
        const leader=Math.min(v.private.seat,...v.private.mutual_wolves);
        const proposal=peers.find(e=>e.text.startsWith('提议'));
        const reply=peers.find(e=>e.text.startsWith('改刀'));
        if(reply)return [move(faction,{text:'接受'+reply.text}),move(attack,{targets:[Number(reply.text.match(/\d+/)[0])]})];
        if(proposal)return [move(faction,{text:'改刀 '+targets.at(-1)+' 号，先留前一位听发言。'}),move(attack,{targets:[targets.at(-1)]})];
        const wait=move(v.options.find(a=>a.tool==='wait'));
        return v.private.seat===leader ? [move(faction,{text:'提议 '+targets[0]+' 号，先看这个刀口。'}), wait] : wait;
    }
    if(attack){
        if(raw(v).some(e=>e.channel==='faction' && e.window_id===v.clock.window && e.text?.startsWith('提议')) &&
            !raw(v).some(e=>e.channel==='faction' && e.window_id===v.clock.window && e.text?.startsWith('改刀')))
            return move(v.options.find(a=>a.tool==='wait'));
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
        if(v.options.some(a=>a.skill==='wolf_attack') && v.clock.night===1 && recallingWolf===undefined && opt('recall')){
            recallingWolf=v.private.seat;
            return move(opt('recall'),{query:'窗口'+v.clock.window});
        }
        const candidacy=opt('sheriff_candidacy'), speech=v.options.find(a=>a.channel==='game');
        if(v.clock.phase==='sheriff_signup' && candidacy)return move(candidacy,{standing:v.private.seat<3});
        if(v.clock.phase==='sheriff_vote' && opt('vote') && opt('recall') && !v.recallPage)
            return move(opt('recall'),{query:'警选'});
        if(v.clock.phase==='sheriff_speech'){
            if(firstSpeaker===undefined)firstSpeaker=v.public.speaker;
            if(speech && !raw(v).some(e=>e.channel==='game' && e.seat===v.private.seat && [opening,challenge].includes(e.text))){
                if(v.private.seat!==firstSpeaker)secondSpeaker??=v.private.seat;
                return move(speech,{text:v.private.seat===firstSpeaker ? opening : v.private.seat===secondSpeaker ? challenge : '我也想听解释。'});
            }
            if(v.private.seat===firstSpeaker && candidacy && raw(v).some(e=>e.text===challenge))return move(candidacy,{standing:false});
            if(opt('end_speech') && v.private.seat!==firstSpeaker)await delay(350);
        }
        return discuss(v);
    });
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    await host.clock.install();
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
    for(let i=0;i<160 && !trace.accepted.some(a=>a.text?.startsWith('提议'));i++)await delay(40);
    await host.clock.fastForward(LISTEN_COOLDOWN_MS);
    for(let i=0;i<160 && !trace.accepted.some(a=>a.text?.startsWith('改刀'));i++)await delay(40);
    if(!trace.accepted.some(a=>a.text?.startsWith('接受')))await host.clock.fastForward(LISTEN_COOLDOWN_MS);
    assert.equal(await finishBoard(host,server,trace,()=>trace.step==='wolves' && trace.night===1 &&
        Date.now()-trace.lastWindow<14500 && trace.accepted.filter(a=>a.window_id===trace.window && a.skill==='wolf_attack').length<2),'victory');
    const log=trace.accepted;
    assert.ok(views.some(v=>lastRecall(v)?.snapshots?.some(frame=>frame.removed?.includes(firstSpeaker))),
        'a voter can recall the observed candidate removal in the same campaign');
    assert.ok(views.some(v=>v.private.seat===recallingWolf && v.clock.night===1 && v.options.some(a=>a.skill==='wolf_attack') && lastRecall(v)?.entries.length),
        'the wolf can use the recalled history to speak before casting its ballot');
    const nightTalk = views.find(v => v.options.some(a=>a.skill==='wolf_attack') && v.options.some(a => a.channel === 'faction'));
    assert.ok(nightTalk.options.some(a=>a.tool==='faction_chat'));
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
            seat:v.private.seat,remaining:v.clock.remainingMs,seen:raw(v).filter(e=>e.channel==='faction').map(e=>e.text),choices:v.options.map(a=>a.key),targets:v.options.find(a=>a.skill==='wolf_attack')?.candidates}))));
    assert.notEqual(first.text.match(/\d+/)[0],response.text.match(/\d+/)[0]);
    assert.ok(trace.rejected.some(a=>a.action==='game_chat' && a.window_id===response.window_id &&
        a.seat===response.seat && a.text===''),'the same wolf can correct its rejected reply to the same proposal');
    assert.ok(views.some(v=>v.private.seat===response.seat && raw(v).some(e=>e.text===first.text)));
    assert.ok(views.some(v=>v.private.seat===first.seat && raw(v).some(e=>e.text===response.text)));
    const attacks=log.filter(a=>a.window_id===first.window_id && a.skill==='wolf_attack');
    assert.equal(new Set(attacks.map(a=>a.seat)).size,2);
    // The responder's rejected chat must not hold up its ballot. Only that chat needs correction.
    assert.deepEqual(attacks.map(a=>a.seat),[response.seat,first.seat]);
    assert.ok(log.indexOf(first)<log.indexOf(attacks[0]) && log.indexOf(attacks[0])<log.indexOf(response) &&
        log.indexOf(response)<log.indexOf(attacks[1]));
    const retry=views.find(v=>v.private.seat===response.seat && v.clock.window===first.window_id &&
        v.feedback?.steps?.some(s=>s.tool==='faction_chat' && s.state==='failed'));
    assert.deepEqual(retry.feedback.steps.map(s=>s.state),['failed','success']);
    assert.ok(!retry.options.some(a=>a.skill==='wolf_attack'));
    assert.ok(attacks.every(a=>a.targets[0]===Number(response.text.match(/\d+/)[0])));
    for(const v of views.filter(v=>v.private.faction!==2)) assert.ok(!JSON.stringify(v).includes(first.text) && !JSON.stringify(v).includes(response.text));
    assert.equal(await host.locator('[data-chat-tab="faction"]').count(),0);
});

test('a human wolf receives the AI response and the AI casts its own attack without a further reply',{timeout:360000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), sampled=[];
    const message='提议 2 号，我想商量今晚的刀口。';
    const followUp='我核对了之前的提议。';
    await mockDecisions(context,v=>{
        trace.lastActivity=Date.now();
        const faction=v.options.find(a=>a.channel==='faction');
        if(v.private.role==='werewolf')sampled.push([v.clock.step,v.options.map(o=>o.key),raw(v).filter(e=>e.channel==='faction').map(e=>e.text)]);
        if(faction && v.clock.step==='wolves'){
            if (!raw(v).some(e=>e.text===message)) return move(v.options.find(a=>a.tool==='wait'));
            const attack=v.options.find(a=>a.skill==='wolf_attack');
            if(!attack){
                assert.equal(v.recallPage.query,message);
                assert.partialDeepStrictEqual(v.batchesRemaining,{faction_chat:1,recall:1});
                return move(faction,{text:followUp});
            }
            return [{tool:'recall',args:{query:message}},move(faction,{text:'收到你对 2 号的提议，我会独立投刀。'}),
                move(attack,{targets:attack.candidates.slice(0,1)})];
        }
        return mockMove(v);
    });
    const host=await selectDeal(context,origin,server,trace,{spectate:false,sheriff:false,credentials:()=>({provider:'deepseek',key:'fake-room-key'}),accept:roles=>roles.get(0)==='werewolf'});
    for(let i=0;i<10;i++){
        const view=await readGameWindow(host);
        if(await host.locator('[data-chat-tab="faction"]').count())break;
        if(view)await server.advance(view);
        await delay(100);
    }
    await host.clock.install();
    await openChat(host);
    await host.locator('[data-chat-tab="faction"]').click();
    await host.getByLabel('发言内容').fill(message);await button(host,'发送发言').click();
    await host.clock.fastForward(LISTEN_COOLDOWN_MS);
    try {await host.locator('.chat-history').getByText('收到你对 2 号的提议，我会独立投刀。',{exact:true}).waitFor();}
    catch {throw new Error('Human/AI transcript '+JSON.stringify({sampled,accepted:trace.accepted}));}
    for(let i=0;i<100 && !trace.accepted.some(a=>a.skill==='wolf_attack');i++)await delay(80);
    const cast=trace.accepted.find(a=>a.skill==='wolf_attack');
    assert.ok(cast && cast.seat!==0 && cast.targets.length===1);
    assert.equal(trace.accepted.filter(a=>a.text==='收到你对 2 号的提议，我会独立投刀。').length,1);
    await host.locator('.chat-history').getByText(followUp,{exact:true}).waitFor();
});

for(const invalid of [false,true]) test('wolves in the final ten seconds can attack after a standalone message and '+
    (invalid?'stop after a rejected attack in the same batch':'include a valid attack with chat'),{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const views=[], accepted=[], seats=new Map(), sent=new Map();
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await host.evaluate(()=>{
        const get=IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get=function(...args){
            const request=get.apply(this,args);
            if(this.name==='notebooks')request.addEventListener('success',event=>event.stopImmediatePropagation());
            return request;
        };
    });
    let window;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(!sent.has(route))sent.set(route,new Map());
        if(m.data?.action)sent.get(route).set(m.request_id,{...m.data,seat:seats.get(route)});
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)seats.set(route,m.current_game.seat);
        const write=sent.get(route)?.get(m.request_id);
        if(m.ok && write)accepted.push(write);
        if(m.event==='room_snapshot' && m.current_game?.night_step==='wolves')window=m.window_id;
        if(window && m.window_id===window && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:10000}));return false;
        }
    });
    await mockDecisions(context,v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(!attack)return skipNight(v) ?? mockMove(v);
        views.push(v);
        const chat={tool:'faction_chat',args:{text:'本次决定一起投刀。'}};
        const ballot=move(attack,{targets:attack.candidates.slice(0,1)});
        if(v.private.seat===views[0].private.seat){
            if(!invalid)return [ballot,chat];
            if(!v.feedback?.steps?.some(s=>s.tool==='faction_chat' && s.state==='success'))
                return [move(attack,{targets:[-1]}),chat];
            assert.match(v.feedback.steps.find(s=>s.tool===attack.tool && s.state==='failed').detail,/targets.*-1/);
            return ballot;
        }
        return v.feedback?.steps?.some(s=>s.tool==='faction_chat' && s.state==='success') ? ballot : chat;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-last-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    for(let i=0;i<150 && accepted.filter(a=>a.window_id===window && a.action==='use_skill').length<(invalid?1:2);i++)await delay(50);
    if(invalid)await host.waitForFunction(win=>Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:batch:'))
        .map(k=>JSON.parse(sessionStorage[k])).some(f=>f.window===win && f.steps?.some(s=>s.state==='failed' && s.detail.includes('-1'))),window);
    assert.equal(views.length,3);
    assert.equal(new Set(views.map(v=>v.private.seat)).size,2);
    for(const v of views){
        assert.ok(v.clock.remainingMs<=10000);
        assert.equal(v.noteStatus,'加载中');
        assert.ok(['recall','wait'].every(tool=>v.options.some(a=>a.tool===tool)));
        assert.ok(!v.options.some(a=>['append_note','update_note','delete_note'].includes(a.tool)));
        assert.deepEqual(accepted.filter(a=>a.seat===v.private.seat && a.window_id===window).map(a=>a.action),
            invalid && v.private.seat===views[0].private.seat?['game_chat']:['game_chat','use_skill']);
    }
});

for(const slow of [false,true]) test(slow
    ? 'a pending notebook receipt does not wake a silent wolf at sixteen seconds'
    : 'a silent wait crosses cooldown and the last sixteen seconds without a decision or a pass',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await host.clock.install();
    if(slow)await holdNoteReceipt(host);
    const views=[];
    let actor,win;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(m.event==='room_snapshot' && m.current_game?.night_step==='wolves')win=m.window_id;
        if(win && m.window_id===win && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:slow?16000:40000}));return false;
        }
    });
    await mockDecisions(context,v=>{
        if(!v.options.some(a=>a.skill==='wolf_attack'))return skipNight(v) ?? mockMove(v);
        actor??=v.private.seat;
        if(v.private.seat!==actor)return;
        views.push(v);
        const wait={tool:'wait',args:{}};
        const note={tool:'append_note',args:{text:'队友没有发言'}};
        if(slow && views.length===1)return [wait,note];
        if(!slow && views.length===1)return [wait,{tool:'faction_chat',args:{text:''}},note];
        return wait;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-repeat-wait-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    for(let i=0;i<120 && !views.length;i++)await delay(40);
    if(slow){
        await host.waitForFunction(()=>!!window.releaseHeldNote);
        await host.clock.fastForward(6500);
    }
    await waitForDecision(host,{window:win,seat:actor,tool:'wait',state:'success'});
    if(slow){
        await host.evaluate(()=>window.releaseHeldNote());
    }
    const saved=await waitForDecision(host,{window:win,seat:actor,tool:'append_note',state:'success'});
    if(!slow){
        assert.deepEqual(saved.steps.map(s=>[s.tool,s.state]),[
            ['append_note','success'],['faction_chat','failed'],['wait','success']]);
        assert.equal(saved.failures,0);
        await host.clock.fastForward(LISTEN_COOLDOWN_MS);
        assert.equal(views.length,1);
        await host.clock.fastForward(6000);
    }
    await delay(250);
    assert.equal(views.length,1);
    assert.ok(slow ? views[0].clock.remainingMs<=16000 : views[0].clock.remainingMs>36000);
    assert.ok(!accepted.some(a=>a.seat===actor && a.window_id===win && a.action==='pass'));
});

for(const writing of [false,true]) test(writing
    ? 'a teammate ballot wakes a waiting wolf after cooldown before its notebook receipt arrives'
    : 'a ballot delivered during inference uses the reserved slot only after cooldown',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await host.clock.install();
    const sendBallot=Promise.withResolvers();
    t.after(()=>sendBallot.resolve());
    if(writing)await holdNoteReceipt(host);
    const held=Promise.withResolvers(), started=Promise.withResolvers(), sockets=new Map(), views=new Map();
    const writes=[], pending=new Map();
    let leader, peer, window;
    const deadlines=new Map();
    t.after(()=>held.resolve());
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(!m.data?.action || m.data.window_id!==window)return;
        if(!pending.has(route))pending.set(route,new Map());
        pending.get(route).set(m.request_id,m.data);
    },(m,route)=>{
        if(m.event==='private_snapshot' && m.current_game)sockets.set(m.current_game.seat,{route,hand:m});
        const action=pending.get(route)?.get(m.request_id);
        if(m.ok && action)writes.push(action);
        if(deadlines.has(route) && m.window_id===window && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:Math.max(0,deadlines.get(route)-Date.now())}));return false;
        }
    });
    await mockDecisions(context,async v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(!attack || v.clock.night!==1){
            const wait=v.options.find(a=>a.tool==='wait');
            if(v.clock.step==='wolves' && wait)return move(wait);
            return skipNight(v) ?? mockMove(v);
        }
        const seat=v.private.seat;
        const prompts=views.get(seat) ?? [];
        prompts.push(v); views.set(seat,prompts);
        leader=Math.min(seat,...v.private.mutual_wolves);
        peer=Math.max(seat,...v.private.mutual_wolves);
        window=v.clock.window;
        if(prompts.length===1){
            const wait=move(v.options.find(a=>a.tool==='wait'));
            if(seat===leader){
                started.resolve();
                await held.promise;
                if(writing)return [wait,{tool:'append_note',args:{text:'等队友投票'}}];
                return wait;
            }
            await sendBallot.promise;
        }
        return move(attack,{targets:[v.private.wolf_attack_votes[0]?.target ??
            attack.candidates.find(n=>n!==seat && !v.private.mutual_wolves.includes(n))]});
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-wait-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await started.promise;
    if(writing){
        // Start the write near cooldown expiry so the independent storage timeout stays in the future.
        await host.clock.fastForward(16000);
        held.resolve();
        await host.waitForFunction(()=>!!window.releaseHeldNote);
    }
    sendBallot.resolve();
    function calibrate(seat,remaining_ms){
        const {route,hand}=sockets.get(seat);
        deadlines.set(route,Date.now()+remaining_ms);
        route.send(JSON.stringify({...hand,event:'calibration',remaining_ms}));
    }
    // Confirm that the leader received the snapshot while the first reply or note receipt is held.
    let votes;
    for(let i=0;i<100 && !votes;i++){
        votes=await host.evaluate(async ({leader,window})=>{
            const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
            try {
                const rows=await new Promise(ok=>{const r=db.transaction('snapshots').objectStore('snapshots').getAll();r.onsuccess=()=>ok(r.result);});
                return rows.find(p=>p.room.window_id===window && p.self.current_game?.seat===leader &&
                    p.self.current_game.wolf_attack_votes?.length)?.self.current_game.wolf_attack_votes;
            } finally {db.close();}
        },{leader,window});
        if(!votes)await delay(50);
    }
    assert.equal(votes?.[0].seat,peer,JSON.stringify({writes,prompts:views.get(peer).map(v=>[v.clock.remainingMs,v.options.map(a=>a.tool)])}));
    assert.equal(views.get(peer).length,1);
    held.resolve();
    await waitForDecision(host,{window,seat:leader,tool:'wait',state:'success'});
    if(!writing)await host.clock.fastForward(12000);
    assert.equal(views.get(leader).length,1);
    if(!writing){
        calibrate(leader,13000);
        await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    }
    await host.clock.fastForward(writing?4000:8000);
    const attacks=()=>writes.filter(a=>a.action==='use_skill');
    for(let i=0;i<100 && attacks().length<2;i++)await delay(50);
    assert.deepEqual(views.get(leader).map(v=>v.private.wolf_attack_votes),[[],votes]);
    const followUp=views.get(leader)[1];
    if(writing){
        assert.equal(followUp.noteStatus,'保存中');
        assert.ok(followUp.clock.remainingMs>16000);
        assert.ok(!followUp.options.some(a=>a.tool==='append_note'));
        await host.evaluate(()=>window.releaseHeldNote());
        await waitForDecision(host,{window,seat:leader,tool:'append_note',state:'success'});
    }else{
        assert.ok(followUp.clock.remainingMs>0 && followUp.clock.remainingMs<=13000);
        assert.ok(followUp.options.some(a=>a.tool==='append_note'));
    }
    assert.ok(['wait','recall'].every(tool=>followUp.options.some(a=>a.tool===tool)));
    assert.ok(!writes.some(a=>a.action==='game_chat'));
    assert.match(followUp.options.find(a=>a.skill==='wolf_attack').task,/本次回复.*投刀.*不要.*wait/);
    assert.deepEqual(attacks().map(a=>a.targets),[[votes[0].target],[votes[0].target]]);
    await host.waitForFunction(id=>{
        const next=document.querySelector('.live-phase')?.dataset.window;
        return next && next!==id;
    },window);
});

test('a rehosted discussion sees a peer reply received during its pending chat',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await host.clock.install();
    const proposal='先听队友的刀口。', answer='我建议另一位。', confirm='收到，我同意。';
    let oldSocket,wolf,windowId,rehoused=false;
    const views=[];
    const accepted=await forwardWithReceipts(host,server.url,(_m,route)=>{if(route===oldSocket)return false;},(m,route)=>{
        if(m.data?.text===proposal)oldSocket=route;
    });
    await mockDecisions(context,v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(!attack)return skipNight(v) ?? mockMove(v);
        const chat=text=>({tool:'faction_chat',args:{text}});
        wolf??=v.private.seat;windowId??=v.clock.window;
        if(rehoused){
            views.push(v);
            if(views.length===1)return [chat(confirm),chat('先确认目标。'),chat('这批讨论结束。')];
            return move(attack,{targets:attack.candidates.slice(0,1)});
        }
        const wait={tool:'wait',args:{}};
        if(v.private.seat===wolf)return [chat(proposal),wait,wait,wait];
        if(raw(v).some(e=>e.text===proposal) && v.options.some(a=>a.tool==='faction_chat'))return [chat(answer),wait];
        return wait;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-pending-chat-'+n,{remember:true});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    for(let i=0;i<160 && !accepted.some(a=>a.text===proposal);i++)await delay(40);
    await host.clock.fastForward(LISTEN_COOLDOWN_MS);
    for(let i=0;i<200 && !accepted.some(a=>a.text===answer);i++)await delay(50);
    assert.ok(accepted.some(a=>a.text===answer));
    const evidence=await host.evaluate(()=>{
        for(const key of Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:requests:'))){
            const s=JSON.parse(sessionStorage[key]);
            if(s.pendingBatch?.remaining?.[0].tool!=='faction_chat')continue;
            const discussion=s.discussion;
            for(const tool of ['wait','end_speak','pass'])s.toolBatches[tool]=['old-1','old-2'];
            sessionStorage.setItem(key,JSON.stringify(s));
            return discussion;
        }
    });
    assert.ok(Array.isArray(evidence?.chats) && evidence.sentAt);
    rehoused=true;await host.reload();await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,wolf).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    const writes=()=>accepted.filter(a=>a.window_id===windowId && a.seat===wolf);
    for(let i=0;i<120 && !writes().some(a=>a.action==='use_skill');i++)await delay(50);
    assert.equal(views.length,2);
    assert.ok(views[0].clock.remainingMs>16000 && views[0].options.some(a=>a.tool==='faction_chat'));
    assert.equal(views[0].batchesRemaining.recall,2);
    assert.partialDeepStrictEqual(views[0].batchesRemaining,{faction_chat:1,use_skill:2});
    assert.partialDeepStrictEqual(views[1].batchesRemaining,{faction_chat:0,use_skill:2});
    for(const view of views){
        assert.ok(['wait','pass'].every(tool=>view.options.some(a=>a.tool===tool)));
        assert.ok(['wait','end_speak','pass'].every(tool=>!(tool in view.batchesRemaining)));
    }
    assert.ok(!views[1].options.some(a=>a.tool==='faction_chat'));
    assert.ok(raw(views[0]).some(e=>e.text===answer));
    assert.deepEqual(views[0].feedback.steps.map(s=>[s.tool,s.state]),[['faction_chat','success'],...Array(3).fill(['wait','success'])]);
    assert.deepEqual(writes().map(a=>a.text ?? a.action),[proposal,confirm,'先确认目标。','这批讨论结束。','use_skill']);
});

for(const urgent of [false,true]) test('rehosting a waiting wolf restores its reserved attack '+
    (urgent?'with a late notebook read':'with its previous notebook'),{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await host.clock.install();
    const sendPeer=Promise.withResolvers();
    t.after(()=>sendPeer.resolve());
    const marker='重连后核对这条刀口笔记', restored=[], waiting=new Set();
    let rehosting=false, windowId, wolf;
    const accepted=await forwardWithReceipts(host,server.url,(m,route)=>{
        if(rehosting && m.window_id===windowId && ['room_snapshot','calibration'].includes(m.event)){
            route.send(JSON.stringify({...m,remaining_ms:urgent?7000:15000}));return false;
        }
    });
    await mockDecisions(context,async v=>{
        const attack=v.options.find(a=>a.skill==='wolf_attack');
        if(!attack)return skipNight(v) ?? mockMove(v);
        windowId=v.clock.window;
        if(!rehosting){
            wolf??=v.private.seat;waiting.add(v.private.seat);
            if(v.private.seat!==wolf){
                await sendPeer.promise;
                return {tool:'pass',args:{}};
            }
            return [{tool:'append_note',args:{text:marker}},{tool:'wait',args:{}}];
        }
        restored.push(v);
        return move(attack,{targets:[attack.candidates.find(n=>n!==wolf && !v.private.mutual_wolves.includes(n))]});
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-rehost-'+n,{remember:true});
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    for(let i=0;i<200 && waiting.size<2;i++)await delay(40);
    assert.equal(waiting.size,2);
    await botRow(host,wolf).getByRole('status').filter({hasText:'等待新事件'}).waitFor();
    sendPeer.resolve();
    for(let i=0;i<160 && !accepted.some(a=>a.action==='pass' && a.seat!==wolf);i++)await delay(40);
    assert.ok(accepted.some(a=>a.action==='pass' && a.seat!==wolf));
    await button(host,'关闭侧栏').click();
    await host.addInitScript(()=>{
        const get=IDBObjectStore.prototype.get;
        IDBObjectStore.prototype.get=function(...args){
            const request=get.apply(this,args);
            if(this.name==='notebooks')request.addEventListener('success',event=>{
                event.stopImmediatePropagation();
                window.releaseNotebook=()=>request.dispatchEvent(new Event('success'));
            },{once:true});
            return request;
        };
    });
    rehosting=true;await host.reload();
    await host.clock.fastForward(LISTEN_COOLDOWN_MS);
    await host.locator('.live-phase[data-window="'+windowId+'"]').waitFor();
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await tab(host,'房间调度').click();
    await botRow(host,wolf).getByRole('checkbox').check();await button(host,'拉入当前房间').click();
    await host.waitForFunction(()=>!!window.releaseNotebook);
    if(!urgent){
        await botRow(host,wolf).getByRole('status').filter({hasText:'等待读取笔记'}).waitFor();
        assert.equal(restored.length,0);
        await host.evaluate(()=>window.releaseNotebook());
    }
    const attacks=()=>accepted.filter(a=>a.window_id===windowId && a.seat===wolf && a.action==='use_skill');
    for(let i=0;i<125 && !attacks().length;i++)await delay(40);
    assert.equal(attacks().length,1);
    assert.equal(restored[0].private.wolf_attack_votes[0].target,null);
    assert.match(restored[0].options.find(a=>a.skill==='wolf_attack').task,/本次回复.*投刀.*不要.*wait/);
    assert.deepEqual(restored[0].feedback.steps.map(s=>[s.tool,s.state]),[['append_note','success'],['wait','success']]);
    if(urgent){
        assert.equal(restored.length,1);
        assert.ok(restored[0].clock.remainingMs>0 && restored[0].clock.remainingMs<=7000);
        assert.equal(restored[0].noteStatus,'加载中');
        await host.evaluate(()=>window.releaseNotebook());
    } else {
        assert.equal(restored[0].noteStatus,'就绪');
        assert.deepEqual(restored[0].notes.map(n=>n.text),[marker]);
    }
    // An actual fetch consumes the restored late slot exactly once.
    if(urgent){
        const saved=await host.evaluate(win=>Object.keys(sessionStorage).filter(k=>k.startsWith('lycan:host:requests:'))
            .map(k=>JSON.parse(sessionStorage.getItem(k))).filter(s=>s.window===win && s.count===2),windowId);
        assert.ok(saved.some(s=>s.continuation===false));
    }
});

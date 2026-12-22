import assert from 'node:assert/strict';
import test from 'node:test';
import {gameServer} from '../game-server.mjs';
import {openReleaseBrowser} from '../release-browser.mjs';
import {button,enter,forwardSocket,player} from '../room-browser.mjs';
import {addSeat,openSeat,hostedRoom,mockDecisions,mockMove} from '../hosted-room.mjs';
import {forwardWithReceipts,delay,move,raw,lastRecall,skipNight} from '../fixtures/ai-dialogue.mjs';

test('an in-flight AI rechecks new evidence and promptly releases a withdrawn invitation in the same window',{timeout:90000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
    const sockets=new Map(), writes=[], withdrawnWrites=[], views=[];
    const resume=Promise.withResolvers(), withdrawn=Promise.withResolvers(), ballot=Promise.withResolvers(), chat=Promise.withResolvers();
    let finalDecisions=0;
    const invitation={action:'decision',decision_id:'55',choices:['accept','reject'],candidates:[],min_targets:0,max_targets:0};
    t.after(()=>{resume.resolve();withdrawn.resolve();chat.resolve();});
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
        if(views.length===1){await resume.promise;return move(option,{standing:false});}
        const pending=v.options.find(a=>a.decision_id===invitation.decision_id);
        if(pending){await withdrawn.promise;return move(pending,{choice:'accept'});}
        const recall=v.options.find(a=>a.action==='recall');
        if(recall && !v.recallPage)return move(recall,{query:'3号'});
        if(recall && v.recallPage.query==='3号')return [move(recall,{query:'更早'}),move(recall,{query:'窗口'+v.clock.window})];
        finalDecisions++; ballot.resolve(); await chat.promise;
        return move(option,{standing:true});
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
    await host.evaluate(()=>new Promise(done=>requestAnimationFrame(()=>requestAnimationFrame(done))));
    withdrawn.resolve();
    await ballot.promise;
    const extra=String(BigInt(seq)+1n);
    socket.send(JSON.stringify({event:'event_batch',room_id:room.room_id,game_id:room.game_id,window_id:room.window_id,version:revoked,
        public_seq:extra,remaining_ms:room.remaining_ms,stream:'public',water:extra,truncated:false,
        events:[{seq:extra,event:'chat',channel:'game',seat:3,window_id:room.window_id,text:'补充发言，权限不变'}]}));
    await host.waitForFunction(async seq=>{
        const db=await new Promise(ok=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);});
        try {
            const events=await new Promise(ok=>{const r=db.transaction('events').objectStore('events').getAll();r.onsuccess=()=>ok(r.result);});
            return events.some(e=>e.seq===seq && e.text==='补充发言，权限不变');
        } finally { db.close(); }
    },extra);
    chat.resolve();
    for(let n=0;n<160 && !writes.length;n++)await delay(40);
    assert.equal(finalDecisions,1,'chat alone must not discard the in-flight decision');
    assert.deepEqual(writes,[true]);
    const firstLookup=views.find(v=>v.recallPage?.query==='3号');
    assert.ok(firstLookup?.recallPage.hasEarlier && lastRecall(firstLookup).entries.length===24);
    const lastLookup=views.find(v=>v.batchesRemaining.recall===0);
    assert.ok(lastLookup && !lastLookup.options.some(a=>a.tool==='recall') && lastLookup.options.some(a=>a.tool==='append_note'));
    const earlier=lastLookup.feedback.steps[0].value.entries;
    assert.ok(earlier.some(r=>r.event.text==='公开发言 0'));
    const firstSeatPage=lastRecall(firstLookup).entries;
    assert.ok([...firstSeatPage,...earlier].some(r=>
        r.event.event==='host_changed' && lastLookup.roster.some(p=>p.user_id===r.event.user_id && p.seat===r.event.seat)));
    assert.ok(views.some(v=>v.recallPage?.query==='窗口'+room.window_id &&
        ['death','card_revealed'].every(type=>lastRecall(v).entries.some(r=>r.event.event===type && r.event.observed_window===room.window_id))));
    assert.ok(views.every(v=>v.roster.every(p=>typeof p.user_id==='string')));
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
    let voteCalls=0, released=false, speechCalls=0, endCalls=0, speechWrites=0, rejectedEnds=0, releaseEnd=false;
    let invalidSpeechWindow, invalidDrafts=0;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(m.data?.text===line){speakerRoute=route;speechWrites++;}
        if(route===speakerRoute && m.data?.action==='end_speech' && !releaseEnd) {
            const error='invalid_command'; if (++rejectedEnds===3) releaseEnd=true;
            route.send(JSON.stringify({ok:false,op:m.op,request_id:m.request_id,error}));
            return false;
        }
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
        if(v.clock.phase==='sheriff_signup')return move(opt('sheriff_candidacy'),{standing:v.private.seat<3});
        if(v.clock.phase==='sheriff_speech' && v.private.seat===v.public.speaker){
            speechWindow??=v.clock.window;
            if(speechWindow===v.clock.window){
                speaker=v.private.seat;
                assert.equal(v.historyGap,true);
                const chat=v.options.find(a=>a.tool==='speak');
                if(v.feedback?.steps?.some(s=>s.tool==='end_speak' && s.state==='failed')){
                    endCalls++;
                    assert.equal(v.batchesRemaining.speak,1);
                    return move(opt('end_speech'));
                }
                if(chat && ++speechCalls===1){
                    await route.fulfill({status:503,json:{error:{message:'offline temporary failure'}}});return;
                }
                return chat ? [move(opt('end_speech')),move(chat,{text:line})] : move(opt('end_speech'));
            }
            invalidSpeechWindow??=v.clock.window;
            if(v.clock.window===invalidSpeechWindow){
                if(invalidDrafts<2){
                    invalidDrafts++; const tool='speak';
                    return move(v.options.find(a=>a.tool===tool),{text:'   '});
                }
                assert.ok(v.options.some(a=>a.tool==='speak'));
                return move(opt('end_speech'));
            }
        }
        if(v.clock.phase==='sheriff_vote' && opt('vote')){
            assert.ok(!opt('wait'),'a ballot must be cast explicitly');
            voter??=v.private.seat;
            if(v.private.seat===voter){
                voteCalls++;
                if(voteCalls===1)assert.ok(opt('recall'),'the in-flight ballot was offered a history lookup');
                await voteGate.promise;
                return [move(opt('recall'),{query:'3号'}),move(opt('vote'),{target:opt('vote').candidates[0]})];
            }
            return move(opt('vote'),{target:opt('vote').candidates[0]});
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
    assert.deepEqual([speechCalls,endCalls,speechWrites,accepted.filter(a=>a.text===line).length],[2,1,1,1]);
    assert.equal(rejectedEnds,3,'the first automatic handoff was rejected and retried without a model request');
    assert.ok(accepted.some(a=>a.action==='end_speech' && a.window_id===speechWindow && a.seat===speaker));
    for(let n=0;n<180 && voter===undefined;n++)await delay(50);
    assert.ok(voter!==undefined);
    assert.equal(invalidDrafts,2);
    assert.ok(accepted.some(a=>a.window_id===invalidSpeechWindow && a.action==='end_speech'));
    assert.ok(!accepted.some(a=>a.window_id===invalidSpeechWindow && a.action==='game_chat'));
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

async function configureTwoWitches(host){
    await button(host,'关闭侧栏').click();await button(host,'配牌与房规').click();
    await host.getByText('编辑角色张数',{exact:true}).click();
    for(const [name,count] of Object.entries({狼人:3,平民:1,觉醒女巫:2,预言家:0,猎人:0,愚者:0,女巫:0}))
        await host.getByRole('spinbutton',{name,exact:true}).fill(String(count));
    await button(host,'应用配牌与房规').click();await host.locator('[data-preset="custom"]').waitFor();
    await button(host,'关闭配置').click();await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();
}

for(const [lost,error] of [['game_chat','forbidden'],['decision','wrong_phase']])
test('a rejected replay of a withdrawn '+lost+' releases the next same-window action',{timeout:60000},async t=>{
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    const collaboration=lost==='decision';
    if(collaboration)await configureTwoWitches(host);
    const replay=Promise.withResolvers(), withdrawn=Promise.withResolvers();
    const roles=new Map(), writes=[], prompts=[];
    let actor,target,windowId,rejection;
    t.after(()=>withdrawn.resolve());
    const accepted=await forwardWithReceipts(host,server.url,(m,route,seat)=>{
        if(m.event==='private_snapshot' && m.current_game)roles.set(seat,m.current_game.role);
        if(seat!==actor || writes.length<2)return;
        if(m.request_id===writes[1].request_id)rejection=m.error;
        if(m.event==='private_snapshot' && m.window_id===windowId && !m.actions.some(a=>collaboration ?
            a.decision_id===writes[0].data.decision_id : a.channel==='faction'))withdrawn.resolve();
    },async m=>{
        if(m.data?.action!==lost || m.data.window_id!==windowId)return;
        writes.push(m);
        if(writes.length===1)return false;
        if(writes.length===2){replay.resolve();await withdrawn.promise;}
    });
    const seats=role=>[...roles.keys()].filter(seat=>roles.get(seat)===role).sort((a,b)=>a-b);
    await mockDecisions(context,v=>{
        const poison=v.options.find(a=>a.skill==='cooperative_poison');
        if(poison){
            // Give the same helper two invitations with distinct targets. Only one will be withdrawn.
            const index=seats('awakened_witch').indexOf(v.private.seat);
            return move(poison,{targets:[seats('werewolf')[index]],helpers:seats('villager')});
        }
        if(collaboration ? v.clock.phase!=='collaboration' : v.clock.step!=='wolves')return skipNight(v) ?? mockMove(v);
        actor??=v.private.seat;
        if(v.private.seat!==actor)return;
        windowId=v.clock.window;
        prompts.push(v);
        if(collaboration){
            const invitation=v.options.find(a=>a.action==='decision');
            target??=invitation.target;
            return move(invitation,{choice:'reject'});
        }
        target??=v.private.mutual_wolves.find(n=>n!==actor);
        const pass={tool:'pass',args:{}};
        return prompts.length===1 ? [{tool:'faction_chat',args:{text:'我会放弃。'}},pass] : pass;
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-withdrawn-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await replay.promise;
    await host.locator('#tool-handle').click();await host.locator('#tool-ai').click();await openSeat(host,target);
    await button(host,'退出房间').click();await button(host,'确认局中离房').click();
    const completed=()=>accepted.filter(a=>a.seat===actor && a.window_id===windowId);
    for(let i=0;i<150 && !completed().length;i++)await delay(40);
    assert.deepEqual(writes[0].data,writes[1].data);
    assert.equal(rejection,error);
    assert.deepEqual(completed().map(a=>a.action),[collaboration ? 'decision' : 'pass']);
    assert.ok(BigInt(completed()[0].sequence)>BigInt(writes[0].data.sequence));
    assert.equal(prompts.length,2);
    if(collaboration){
        assert.notEqual(completed()[0].decision_id,writes[0].data.decision_id);
        assert.equal(prompts[1].batchesRemaining.reply,2);
    }else{
        // Once the channel disappears, only a charged chat batch would keep it in the budget.
        assert.ok(!('faction_chat' in prompts[1].batchesRemaining));
    }
    assert.equal(prompts[1].feedback.steps[0].state,'unconfirmed');
    assert.match(prompts[1].feedback.steps[0].nextAction,/已失效/);
});

for(const [scenario,title] of [
    ['model','one hosted helper answers two real invitations and surviving wolves open the next discussion'],
    ['hidden','an exhausted helper rejects a new invitation in the same window'],
    ['busy','an exhausted helper retries its second rejection when the first receipt precedes its snapshot'],
]) test(title,{timeout:120000},async t=>{
    const automatic=scenario!=='model';
    const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
    const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true});
    await configureTwoWitches(host);
    const roles=new Map(), hands=new Map(), pending=new Map(), accepted=[], discussions=[];
    let nightTwo, previousLeader, helper, droppedDecision, invalidChannel, chatSeat, chatDecision;
    let invalidMessages=0, hiddenDecision;
    const rejections=[], held=[];
    let delayedRoute;
    await forwardSocket(host,server.url,server.url,(m,route)=>{
        if(!pending.has(route))pending.set(route,new Map());
        const hand=hands.get(route);
        if(m.data?.action && hand?.current_game){
            if(scenario==='busy' && m.data.action==='decision' && hand.current_game.seat===helper){
                rejections.push(m.data);
                if(rejections.length===1)delayedRoute=route;
                if(rejections.length===2){
                    delayedRoute=undefined;
                    route.send(JSON.stringify({op:m.op,request_id:m.request_id,ok:false,error:'busy'}));
                    for(const frame of held)route.send(JSON.stringify(frame));
                    return false;
                }
            }
            const offered=hand.actions.find(a=>a.skill_instance_id===m.data.skill_instance_id && a.action===m.data.action);
            pending.get(route).set(m.request_id,{...m.data,seat:hand.current_game.seat,skill:offered?.skill});
        }
    },(m,route)=>{
        if(route===delayedRoute && m.event){held.push(m);return false;}
        if(m.event==='private_snapshot' && m.current_game){
            hands.set(route,m);roles.set(m.current_game.seat,m.current_game.role);
            if(scenario==='hidden' && m.current_game.seat===helper){
                const invitations=m.actions.filter(a=>a.action==='decision');
                if(invitations.length===2){
                    hiddenDecision??=invitations[1].decision_id;
                    route.send(JSON.stringify({...m,actions:m.actions.filter(a=>a.decision_id!==hiddenDecision)}));
                    return false;
                }
            }
        }
        if(m.event==='room_snapshot' && m.current_game?.night===2 && m.current_game.night_step==='wolves'){
            nightTwo=m.window_id;route.send(JSON.stringify({...m,remaining_ms:12000}));return false;
        }
        if(nightTwo && m.event==='calibration' && m.window_id===nightTwo)return false;
        const action=pending.get(route)?.get(m.request_id);
        if(m.ok && action){
            accepted.push(action);
            if(scenario!=='busy' && action.action==='decision' && action.seat===helper && droppedDecision===undefined){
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
        if(v.clock.night===2 && poison){
            // The second potion requires two helpers, which opens a real private discussion for this invitation.
            const helpers=poison.helpers.filter(seat=>roles.get(seat)==='werewolf');
            chatSeat=Math.min(...helpers);
            return move(poison,{targets:poison.candidates.slice(0,1),helpers});
        }
        if(v.clock.phase==='collaboration' && option('decision')){
            if(automatic && v.clock.night===1 && v.private.seat===helper){
                assert.equal(v.options.filter(a=>a.action==='decision').length,scenario==='hidden' ? 1 : 2);
                invalidMessages++;
                return move(option('decision'),{choice:'invalid'});
            }
            if(v.private.seat===chatSeat && v.clock.night===2){
                if(invalidMessages<2){
                    const chat=v.options.find(a=>invalidChannel ? a.tool===invalidChannel : a.channel==='collaboration');
                    assert.ok(chat);
                    invalidChannel=chat.tool; chatDecision=chat.decision_id;
                    return move(chat,{text:++invalidMessages===1 ? '   ' : '狼'.repeat(501)});
                }
                const reply=v.options.find(a=>a.action==='decision' && a.decision_id===chatDecision);
                if(reply){
                    const chat=v.options.find(a=>a.tool===invalidChannel);
                    const remaining=v.batchesRemaining.collaboration_chat;
                    if(remaining>0){
                        const messages=remaining===2?['先核对目标。','我可以协助。','请各自确认。']:['收到。','我同意。'];
                        return messages.map(text=>move(chat,{text}));
                    }
                    assert.ok(!chat && v.batchesRemaining.reply>0);
                    return move(reply,{choice:'accept'});
                }
            }
            return v.options.filter(a=>a.action==='decision').map(a=>move(a,{choice:'accept'}));
        }
        if(v.clock.step==='wolves' && v.clock.night===2){
            const chat=v.options.find(a=>a.channel==='faction');
            const attack=v.options.find(a=>a.skill==='wolf_attack');
            if(!attack)return move(option('wait'));
            const ballot=move(attack,{targets:[helper]});
            if(!chat)return ballot;
            discussions.push(v);
            return [move(chat,{text:'我们两个仍在场，先看今晚的目标。'}),ballot];
        }
        if(v.clock.phase==='exile_vote' && option('vote'))return move(option('vote'),{target:null});
        return skipNight(v) ?? mockMove(v);
    });
    for(let n=0;n<6;n++)await addSeat(host,n,'deepseek','offline-coop-'+n);
    await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    const answers=()=>accepted.filter(a=>a.action==='decision' && a.seat===helper && a.choice===(automatic?'reject':'accept'));
    for(let n=0;n<280 && answers().length<2;n++)await delay(100);
    assert.equal(new Set(answers().map(a=>a.decision_id)).size,2);
    assert.equal(answers().length,2);
    if(scenario!=='busy')assert.equal(droppedDecision,answers()[0].decision_id);
    if(automatic){
        assert.equal(invalidMessages,3);
        if(scenario==='hidden')assert.equal(answers()[1].decision_id,hiddenDecision);
        else {
            assert.equal(rejections.length,3);
            assert.deepEqual(rejections[2],rejections[1]);
        }
        assert.equal(answers()[1].window_id,answers()[0].window_id);
        return;
    }
    // Advance announcement-only windows, preserving every action in the short second wolf window.
    for(let n=0;n<150 && !nightTwo;n++){
        const phase=await host.locator('.live-phase').getAttribute('data-phase');
        if(['dawn','last_words'].includes(phase))await server.advance();
        await delay(100);
    }
    const attacks=()=>accepted.filter(a=>a.skill==='wolf_attack' && a.window_id===nightTwo);
    for(let n=0;n<150 && attacks().length<2;n++)await delay(100);
    const survivors=[...roles].filter(([seat,role])=>role==='werewolf' && seat!==previousLeader).map(([seat])=>seat);
    assert.ok(survivors.includes(discussions[0]?.private.seat));
    assert.ok(discussions[0].roster.some(p=>p.seat===previousLeader && !p.alive));
    assert.deepEqual(attacks().map(a=>a.seat).sort(),survivors.sort());
    const confirmed=()=>accepted.some(a=>a.action==='decision' && a.seat===chatSeat && a.decision_id===chatDecision);
    for(let n=0;n<200 && !confirmed();n++)await delay(60);
    assert.equal(invalidMessages,2);
    assert.deepEqual(accepted.filter(a=>a.seat===chatSeat && a.decision_id===chatDecision && a.action==='game_chat')
        .map(a=>a.text),['先核对目标。','我可以协助。','请各自确认。','收到。','我同意。']);
    assert.ok(confirmed(),'invalid collaboration messages leave the same invitation available to answer');
});

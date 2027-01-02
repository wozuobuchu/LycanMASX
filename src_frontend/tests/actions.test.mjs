import assert from 'node:assert/strict';
import test from 'node:test';
import { ActionQueue, allowed, chatText } from '../src/protocol/actions.ts';
import { Connection } from '../src/protocol/connection.ts';
import { RoomFeed } from '../src/protocol/feed.ts';
import { GameError } from '../src/protocol/messages.ts';
import { roomResult } from '../src/protocol/room-result.ts';
import { acceptDraft, canSend, chatChannels, pruneDrafts } from '../src/ui/chat/channels.ts';
import { chatHistory, unreadCounts } from '../src/ui/chat/history.ts';
import { ChatAttention, pendingChoices } from '../src/ui/chat-attention.ts';

test('chat maps stream, invitation and read permission to the right tab and unread count',()=>{
    const actions=[{action:'game_chat',channel:'game'}, {action:'game_chat',channel:'faction'},
        ...['1','2'].map(decision_id=>({action:'game_chat',channel:'collaboration',decision_id})),{action:'spectator_chat'}];
    const self={chat:{game:'write',faction:'read',collaboration:'write',spectator:'write'},actions};
    const tabs=chatChannels({room:{running:true},self});
    assert.deepEqual(tabs.map(t=>t.key),['main','faction','invite/1','invite/2','spectator']);
    assert.deepEqual(tabs.map(t=>canSend(t,true,false)),[true,false,true,true,true]);
    assert.deepEqual(tabs.map(t=>canSend(t,true,true)),[false,false,false,false,true]);
    assert.equal(canSend(tabs[0],false,false),false);
    assert.equal(tabs[3].action,actions[3]);
    const row=(stream,seq,channel,decision_id)=>({stream,live:true,event:{event:'chat',seq,channel,decision_id}});
    const lines=[row('public','1','game'),row('public','2','faction'),row('private','1','faction'),
        row('private','2','collaboration','2'),row('private','3','collaboration','3'),row('private','4','game'),
        row('private','5','spectator')];
    const {groups,hiddenIds}=chatHistory(tabs,lines,[]);
    assert.deepEqual(hiddenIds,['public/2','private/3','private/4']);
    assert.deepEqual(groups.main.map(l=>l.id),['public/1']);
    assert.deepEqual(groups['invite/2'].map(l=>l.id),['private/2']);
    assert.deepEqual(unreadCounts(groups,{main:'public/1',spectator:'private/5'}),
        {main:0,faction:1,'invite/1':0,'invite/2':1,spectator:0});
    const lobby=chatChannels({room:{running:false},self:{actions:[actions[4]],chat:{spectator:'write'}}});
    assert.deepEqual(lobby.map(t=>t.channel),['spectator']);
    assert.equal(chatHistory(lobby,[],[{local_index:1,event:'chat'}]).groups.main[0].id,'room/1');
});

test('a withdrawn invitation and its late receipt cannot erase another or a retyped draft',()=>{
    const drafts={'invite/1':{text:'同样的回复',intentId:'a'},'invite/2':{text:'同样的回复',intentId:'b'}};
    pruneDrafts(drafts,[{key:'invite/2'}]);
    assert.deepEqual(Object.keys(drafts),['invite/2']);
    acceptDraft(drafts,'a');
    assert.equal(drafts['invite/2'].intentId,'b');
    drafts['invite/2']={text:'同样的回复'};
    acceptDraft(drafts,'b');
    assert.equal(drafts['invite/2'].text,'同样的回复');
    drafts['invite/2'].intentId='c';
    acceptDraft(drafts,'c');
    assert.deepEqual(drafts,{});
});

test('chat skips initial, replayed, judge and own lines, and only opens for a new peer', () => {
    const policy=new ChatAttention();
    const main=[], sync=()=>policy.update({main},{},'1',[]);
    const push=(id,live=true,kind='chat',sender='2')=>main.push({id,live,kind,m:{sender}});
    push('1'); assert.equal(sync(),undefined);
    push('2',false); push('3',true,'judge'); push('4',true,'chat','1');
    assert.equal(sync(),undefined);
    push('5');assert.deepEqual(sync(),{fold:false,channel:'main'});
    assert.equal(sync(),undefined);
});

test('a prompt folds once, preserves voluntary reading and releases deferred messages only if unread and authorized', () => {
    for(const state of ['read','unread','lost']){
        const policy=new ChatAttention();
        const groups={faction:[]}, seen={};
        const sync=(tasks=[])=>policy.update(groups,seen,'1',tasks);
        sync();
        assert.deepEqual(sync(['a','b']),{fold:true});
        groups.faction.push({id:'5',live:true,kind:'chat',m:{sender:'2'}});
        assert.equal(sync(['a','b']),undefined);
        assert.equal(sync(['b']),undefined);
        if(state==='read')seen.faction='5';
        if(state==='lost')delete groups.faction;
        assert.deepEqual(sync(),state==='unread'?{fold:false,channel:'faction'}:undefined);
        assert.equal(sync(),undefined);
    }
});

test('speech, optional interruptions and answered decisions do not preempt chat',()=>{
    const offers=[{action:'end_speech'},{action:'use_skill',skill:'self_destruct'},
        {action:'sheriff_candidacy',standing:[false]},{action:'vote'},
        {action:'decision',decision_id:'3'},{action:'decision',decision_id:'4'}];
    assert.deepEqual(pendingChoices(offers,[{action:'vote'},{action:'decision',decision_id:'3'}],'5','sheriff_speech'),['5:decision/4']);
    const duel={action:'use_skill',skill:'duel',skill_instance_id:'17'};
    assert.deepEqual(pendingChoices([offers[0],duel],[],'6','day_speech',offers[0]),[]);
    assert.deepEqual(pendingChoices([offers[0],duel],[],'6','tie_speech',duel),['6:use_skill/17']);
    assert.deepEqual(pendingChoices([duel],[],'7','night_actions'),['7:use_skill/17']);
    const reply = {...duel,action:'decision',decision_id:'3'};
    assert.deepEqual(pendingChoices([reply,{...reply,decision_id:'4'}],[{action:'decision',decision_id:'3'}],'8','death_skill'),
        ['8:decision/17/4']);
});

test('private channel access changes do not replay old live chat or reveal a deferred line',()=>{
    const policy=new ChatAttention();
    const faction=[{id:'private/3',live:true,kind:'chat',m:{sender:'2'}}];
    policy.update({faction},{},'1',[]);
    assert.equal(policy.update({},{},'1',[],['private/3','private/4']),undefined);
    faction.push({...faction[0],id:'private/4'});
    assert.equal(policy.update({faction},{},'1',[]),undefined);
    faction.push({...faction[0],id:'private/5'});
    assert.deepEqual(policy.update({faction},{},'1',[]),{fold:false,channel:'faction'});
});

test('seat queue serializes chat and ballot, reconciles before a bounded retry, and rejects withdrawn actions', async () => {
    const vote={action:'vote',candidates:[null,0,1]}, chat={action:'game_chat',channel:'game'};
    const pair={room:{room_id:'0',game_id:'0',window_id:'1',running:true,public_seq:'0',members:[]},
        self:{user_id:'0',private_stream_id:'1',private_seq:'0',actions:[vote,chat],chat:{game:'write'},current_game:{last_sequence:null,submitted:[]}}};
    const calls=[], states=[];
    let timeouts=1, refreshes=0;
    const c={endpoint:'ws://local',credentials:{user_id:'0',recordingKey:'test'},settings:{retries:1},feed:{pair,deadline:null},
        request:async (op,{data},progress)=>{
            calls.push({...data}); progress(true); await Promise.resolve(); progress(false);
            if (timeouts-- > 0) throw new GameError('timeout');
            return {ok:true};
        },
        refreshPair:async()=>{refreshes++;return pair;}
    };
    const queue=new ActionQueue(c,(key,state,code)=>states.push([key,state,code]));
    const human=queue.submit(vote,{target:0}),ai=queue.submitTracked(chat,{text:'同一序列'},{batchId:'chat',index:0});
    assert.deepEqual(await Promise.all([human,ai.finished]),[true,true]);
    assert.deepEqual([ai.receipt().window,ai.receipt().step,ai.receipt().state],['1',{batchId:'chat',index:0},'accepted']);
    assert.deepEqual(calls.map(d=>[d.action,d.sequence]),[['vote','0'],['vote','0'],['game_chat','1']]);
    assert.equal(refreshes,1);
    assert.equal(states.at(-1)[1],'accepted');
    c.settings.retries=0; timeouts=2;
    await queue.submit(vote,{target:null});
    assert.equal(calls.length,4); assert.equal(states.at(-1)[2],'retry_exhausted');
    pair.self.actions=[];
    await queue.submit(vote,{target:1});
    assert.equal(calls.length,4); assert.equal(states.at(-1)[2],'wrong_phase');
    const hosted=new ActionQueue(c,()=>{},undefined,true);
    const stale=hosted.submitTracked(vote,{target:1},{batchId:'expired',index:0});
    pair.room.window_id='2';
    assert.equal(await stale.finished,false);
    assert.equal(stale.receipt().code,'stale_window');
    const invalid=hosted.submitTracked(vote,{target:1},{batchId:'same',index:0});
    assert.equal(await invalid.finished,false);
    assert.equal(invalid.receipt().code,'wrong_phase');
    assert.equal(calls.length,4);
    assert.equal(roomResult({op:'create_room',room:null},'0',pair),'accepted');
    assert.equal(roomResult({op:'join_room',room:null,target:'1'},'0',pair),'unknown');
    const start={op:'game_request',room:'0',game:null,fields:{data:{action:'start',locked_role:'seer'}}};
    pair.self.current_game.dealt_role='villager';
    assert.equal(roomResult(start,'0',pair),'unknown');
    pair.self.current_game.dealt_role='seer';
    assert.equal(roomResult(start,'0',pair),'accepted');
});

test('action fields and Unicode chat limits use only current private choices', () => {
    const a={action:'use_skill',skill_instance_id:'0',candidates:[0,1],min_targets:1,max_targets:1,helpers:[2,3],helper_count:2,selected_skills:['protect']};
    const p={self:{actions:[a]}};
    const args={targets:[0],helpers:[2,3],selected_skill:'protect'};
    assert.ok(allowed(p,a,args));
    for(const change of [{targets:[]},{targets:[2]},{helpers:[2,2]},{selected_skill:'other'}]) assert.ok(!allowed(p,a,{...args,...change}));
    assert.ok(!allowed(p,{...a,skill_instance_id:'1'},args));
    assert.ok(chatText('🐺'.repeat(500)));
    for (const text of ['🐺'.repeat(501),'\t\r\n ','狼\u0000']) assert.equal(chatText(text),false);
    assert.equal(chatText('🐺',500,3),false);
});

test('rejected drafts consume no sequence and observer messages bypass the game clock', async () => {
    const game = {action:'game_chat',channel:'game'}, observer = {action:'spectator_chat'};
    const pair = {room:{room_id:'1',game_id:'2',window_id:'3',running:true,public_seq:'0'},
        self:{private_stream_id:'4',actions:[game,observer],chat:{game:'write',spectator:'write'},
            current_game:{last_sequence:'7',submitted:[]}}};
    const writes = [], states = [];
    const client = {connection:{limits:{codepoints:2,chatBytes:4}},feed:{pair,deadline:null},
        request:async (_,{data}) => { writes.push(data); return {ok:true}; }};
    const queue = new ActionQueue(client,(_key,state,code) => states.push([state,code]));
    for (const text of ['abc','🐺a']) {
        assert.equal(await queue.submit(game,{text}),false);
        assert.deepEqual(states.at(-1),['failed','invalid_chat']);
    }
    client.feed.deadline = 0;
    assert.equal(await queue.submit(game,{text:'🐺'}),false);
    assert.deepEqual(states.at(-1),['failed','deadline_passed']);
    assert.equal(await queue.submit(observer,{text:'🐺'}),true);
    client.feed.deadline = null;
    assert.equal(await queue.submit(game,{text:'🐺'}),true);
    assert.deepEqual(writes,[{action:'spectator_chat',text:'🐺'},
        {action:'game_chat',text:'🐺',game_id:'2',window_id:'3',sequence:'8'}]);
});

test('two invitations keep their sequences when the first receipt precedes its board', async () => {
    for (const [loseRefresh,retries] of [[false,1],[true,1],[true,0]]) {
        const invitations=['20','21'].map(decision_id=>({action:'decision',decision_id,choices:['reject']}));
        const hand={last_sequence:'4',submitted:[]};
        const pair={room:{room_id:'1',game_id:'1',window_id:'2',version:'9',running:true},
            self:{private_stream_id:'3',current_game:hand,actions:invitations}};
        const writes=[],updates=[];
        let refreshes=0;
        const queue=new ActionQueue({feed:{pair},settings:{retries},request:async(_op,{data})=>{
            writes.push(data);
            if(writes.length===2)throw new GameError('busy');
        },refreshPair:async()=>{
            hand.last_sequence='5';hand.submitted=[{action:'decision',decision_id:'20',choice:'reject'}];
            pair.self.actions=[invitations[1]];
            if(++refreshes===1 && loseRefresh)throw new GameError('timeout');
            return pair;
        }},(...update)=>updates.push(update));
        const reject=action=>queue.submit(action,{choice:'reject',targets:[]});
        assert.equal(await reject(invitations[0]),true);
        assert.equal(await reject(invitations[1]),!loseRefresh);
        if(loseRefresh){
            assert.equal(queue.hasPending,true);
            pair.room.version='10';queue.reconcileObserved(pair);
            await new Promise(setImmediate);
        }
        assert.equal(queue.hasPending,false);
        assert.deepEqual(writes.slice(0,2).map(w=>[w.decision_id,w.sequence]),[['20','5'],['21','6']]);
        assert.equal(writes.length,2+retries);
        if(retries)assert.deepEqual(writes[1],writes[2]);
        else assert.deepEqual(updates.at(-1).slice(1,3),['failed','retry_exhausted']);
    }
});

test('a replacement ballot and an older identical observer message cannot confirm a lost request', async () => {
    const vote={action:'vote',candidates:[0,1,null]}, chat={action:'spectator_chat'};
    const pair={room:{room_id:'2',game_id:'3',window_id:'9',running:true},self:{user_id:'8',private_stream_id:'5',
        private_seq:'10',actions:[vote,chat],chat:{spectator:'write'},current_game:{last_sequence:'3',submitted:[]}}};
    let failure='disconnected', writes=0;
    const updates=[], oldChat={stream:'private',event:{event:'chat',sender:'8',channel:'spectator',seq:'11',text:'相同发言'}};
    const client={endpoint:'ws://local',credentials:{user_id:'8',recordingKey:'takeover'},settings:{retries:0},feed:{pair},
        request:async()=>{writes++;throw new GameError(failure);}, refreshPair:async()=>pair, recover:async()=>{},history:async()=>[oldChat]};
    const queue=new ActionQueue(client,(key,state,reason)=>updates.push([state,reason]));
    await queue.submit(vote,{target:0});
    pair.self.current_game={last_sequence:'4',submitted:[{action:'vote',target:1}]};
    await queue.verify();
    assert.deepEqual(updates.at(-1),['unknown','unconfirmed']);
    queue.dismiss();
    for (const [code,expected] of [['busy','failed'],['timeout','unknown']]) {
        failure=code;
        assert.equal(await queue.submit(chat,{text:'相同发言'}),false);
        assert.equal(updates.at(-1)[0],expected);
    }
    assert.equal(writes,3);
});

test('restoring an older hosted signup respects the standing already confirmed by the server', async t => {
    const saved=new Map();
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
        getItem:key=>saved.get(key) ?? null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key),
    }});
    t.after(()=>{
        if(descriptor)Object.defineProperty(globalThis,'sessionStorage',descriptor);
        else delete globalThis.sessionStorage;
    });
    const action={action:'sheriff_candidacy',standing:[true,false]};
    const key=JSON.stringify(['lycan:pending','ws://local','legacy','1']);
    for(const hosted of [true,false]) for(const standing of [false,true,undefined]){
        const submitted=standing===undefined ? [] : [{action:action.action,standing}];
        const pair={room:{room_id:'1',game_id:'2',window_id:'3',running:true,current_game:{phase:'sheriff_signup'}},
            self:{private_stream_id:'4',actions:[action],current_game:{last_sequence:'5',submitted}}};
        const intent={id:'previous',key:action.action,action,args:{standing:!standing},room:'1',game:'2',window:'3',
            running:true,stream:'4',sequence:'6',before:'5',attempts:0};
        saved.set(key,JSON.stringify(intent));
        const writes=[],states=[];
        const queue=new ActionQueue({endpoint:'ws://local',credentials:{user_id:'1',recordingKey:'legacy'},
            feed:{pair},settings:{retries:1},request:async(_op,{data})=>writes.push(data)},(_key,state)=>states.push(state),undefined,hosted);
        queue.restore(pair);
        await new Promise(setImmediate);
        const shouldReplay=!hosted || !submitted.length;
        assert.deepEqual(writes.map(w=>[w.standing,w.sequence]),shouldReplay ? [[!standing,'6']] : []);
        assert.equal(queue.acceptedInWindow(pair,action.action),shouldReplay);
        assert.equal(states.at(-1),shouldReplay ? 'accepted' : 'signup_closed');
        assert.equal(queue.hasPending,false);
        assert.equal(saved.has(key),false);
    }
});

test('a rehosted speaker carries the echoed sequence into its handoff and the next restore',async t=>{
    const saved=new Map(), descriptor=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
        getItem:key=>saved.get(key) ?? null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key),
    }});
    t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'sessionStorage',descriptor);else delete globalThis.sessionStorage;});
    const speech={action:'game_chat',channel:'game'}, handoff={action:'end_speech'};
    const pair={room:{room_id:'1',game_id:'2',window_id:'3',running:true,public_seq:'4'},self:{user_id:'5',private_stream_id:'6',
        chat:{game:'write'},actions:[speech,handoff],current_game:{last_sequence:'7',submitted:[]}}};
    const text='发言结束', writes=[];
    const rows=[{stream:'public',event:{event:'chat',channel:'game',sender:'5',window_id:'3',seq:'5',text}}];
    const client={endpoint:'ws://local',credentials:{user_id:'5',recordingKey:'speaker'},feed:{pair},
        request:async(_op,{data})=>{writes.push(data);return {ok:true};}};
    const key=JSON.stringify(['lycan:pending','ws://local','speaker','5']);
    saved.set(key,JSON.stringify({id:'previous',key:'game_chat/game',action:speech,args:{text},room:'1',game:'2',window:'3',
        running:true,stream:'6',sequence:'8',before:'7',water:'4',attempts:0}));
    const queue=()=>new ActionQueue(client,()=>{},()=>rows,true);
    const restored=queue();
    restored.restore(pair,true);
    await new Promise(setImmediate);
    assert.equal(restored.takeRestoredWrite(pair).state,'accepted');
    assert.equal(await restored.submit(handoff,{}),true);
    assert.equal(saved.has(key),false);
    pair.room.window_id='4';
    assert.equal(await queue().submit(speech,{text:'新窗口'}),true);
    pair.room.game_id='9';pair.self.current_game.last_sequence=null;
    assert.equal(await queue().submit(speech,{text:'新对局'}),true);
    assert.deepEqual(writes.map(w=>w.sequence),['9','10','0']);
    const ref={batchId:'batch-a',index:1};
    const tracked=queue().submitTracked(handoff,{},ref);
    assert.equal(await tracked.finished,true);
    const afterReceipt=queue();
    afterReceipt.restore(pair,true);
    const settled=afterReceipt.takeRestoredWrite(pair);
    assert.deepEqual([settled.step,settled.id,settled.sequence,settled.state],[ref,tracked.receipt().id,'1','accepted']);
    assert.equal(writes.length,4,'restoring a settled command must not send it again');
});

test('a pending ballot releases its departed target and keeps the late receipt separate from the new ballot',async()=>{
    const vote={action:'vote',candidates:[2,3,null]}, hand={last_sequence:'7',submitted:[]};
    const pair={room:{room_id:'1',game_id:'2',window_id:'3',running:true},self:{private_stream_id:'5',actions:[vote],current_game:hand}};
    const receipts=[],writes=[],updates=[], replacement=Promise.withResolvers();
    const client={feed:{pair},settings:{retries:1},refreshPair:async()=>pair,
        connection:{retiredReceipt:(_id,_game,late)=>{
            const reply=Promise.withResolvers();
            receipts.push({reply,late});
            return reply.promise;
        }},
        request:async(_op,{data},progress)=>{
            writes.push(data);progress(true,{connection_id:'1',request_id:String(writes.length)});
            if(writes.length===1)throw new GameError('timeout');
            if(writes.length===2){
                receipts[1].reply.resolve({ok:false,error:'invalid_target'});
                throw new GameError('invalid_target',{ok:false});
            }
            return replacement.promise;
        }};
    const queue=new ActionQueue(client,(...update)=>updates.push(update),undefined,true);
    const original=queue.submitTracked(vote,{target:2},{batchId:'batch',index:1});
    assert.equal(await original.finished,false);
    queue.reconcileObserved(pair);
    assert.ok(queue.hasPending);
    pair.self.actions=[{...vote,candidates:[3,null]}];
    queue.reconcileObserved(pair);
    assert.equal(queue.hasPending,false);
    assert.equal(updates.at(-1)[1],'vote_reopened');
    assert.equal(queue.takeReopenedAction(pair),true);
    const late=original.receipt().lateReceipt, corrected=queue.submitTracked(pair.self.actions[0],{target:3},{batchId:'batch',index:0});
    await new Promise(setImmediate);
    const rejected={ok:false,error:'invalid_target'};
    receipts[0].reply.resolve(rejected);
    await receipts[0].late(rejected);
    assert.deepEqual(await late,{state:'failed',code:'invalid_target'});
    assert.ok(queue.hasPending);
    receipts[2].reply.resolve({ok:true});replacement.resolve({ok:true});
    assert.equal(await corrected.finished,true);
    assert.equal(corrected.receipt().lateReceipt,undefined,'a definitive receipt cannot amend the outcome of later batch steps');
    assert.deepEqual([original.receipt().step.index,original.receipt().sequence,corrected.receipt().step.index,corrected.receipt().sequence],[1,'8',0,'9']);
    assert.notEqual(corrected.receipt().id,original.receipt().id);
    assert.deepEqual(writes.map(w=>[w.target,w.sequence]),[[2,'8'],[2,'8'],[3,'9']]);
});

test('a rehost preserves the retired command acknowledgement without replaying its ballot',async t=>{
    const storage=new Map(), descriptor=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
        getItem:key=>storage.get(key) ?? null,setItem:(key,value)=>storage.set(key,value),removeItem:key=>storage.delete(key),
    }});
    t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'sessionStorage',descriptor);else delete globalThis.sessionStorage;});
    const vote={action:'vote',candidates:[2,3,null]};
    const pair={room:{room_id:'1',game_id:'2',window_id:'3',running:true},self:{private_stream_id:'5',actions:[vote],
        current_game:{last_sequence:'7',submitted:[]}}};
    const ack=Promise.withResolvers(),wire=Promise.withResolvers(),writes=[];
    const client={endpoint:'ws://local',credentials:{user_id:'0',recordingKey:'late-vote'},feed:{pair},
        connection:{retiredReceipt:()=>ack.promise},request:(_op,{data},progress)=>{
            writes.push(data);progress(true,{connection_id:'1',request_id:'1'});return wire.promise;
        }};
    const queue=()=>new ActionQueue(client,()=>{},undefined,true);
    const online=queue(),ref={batchId:'first-batch',index:1};
    const command=online.submitTracked(vote,{target:2},ref);
    await new Promise(setImmediate);
    pair.self.actions=[{...vote,candidates:[3,null]}];
    online.reconcileObserved(pair);
    assert.equal(await command.finished,false);
    ack.resolve({ok:true});wire.resolve({ok:true});
    await new Promise(setImmediate);
    const afterReceipt=queue();
    afterReceipt.restore(pair,true);
    const restored=afterReceipt.takeRestoredWrite(pair);
    assert.deepEqual([restored.step,restored.id,restored.sequence,restored.state],[ref,command.receipt().id,'8','vote_reopened']);
    assert.deepEqual(await restored.lateReceipt,{state:'accepted'});
    assert.equal(writes.length,1);
});

test('hosted writes release on matching evidence or window closure and ignore the old transport result', {timeout:3000}, async () => {
    const vote={action:'vote',candidates:[0,1,null]};
    for(const timing of ['receipt','verification']) for(const confirmed of [true,false]){
        const hand={last_sequence:'6',submitted:[]};
        const pair={room:{room_id:'1',game_id:'2',window_id:'3',running:true},
            self:{private_stream_id:'4',actions:[vote],current_game:hand}};
        const requests=[], updates=[], verification=Promise.withResolvers();
        let refreshes=0;
        const client={feed:{pair},settings:{retries:1},refreshPair:()=>{refreshes++;return verification.promise;},request:(_op,{data},progress)=>{
            const receipt=Promise.withResolvers();
            requests.push({data,receipt});progress(true);
            return receipt.promise.finally(()=>progress(false));
        }};
        const queue=new ActionQueue(client,(...update)=>updates.push(update));
        const first=queue.submit(vote,{target:1});
        await new Promise(setImmediate);
        if(timing==='verification'){
            requests[0].receipt.reject(new GameError('timeout'));
            await new Promise(setImmediate);
            assert.equal(refreshes,1);
        }
        hand.submitted=[{action:'vote',target:1}];
        queue.reconcileObserved(pair); // The matching choice predates this write's sequence.
        hand.last_sequence='7';hand.submitted=[{action:'vote',target:0}];
        queue.reconcileObserved(pair); // Another choice used the sequence.
        await new Promise(setImmediate);
        assert.equal(queue.hasPending,true);
        if(confirmed)hand.submitted=[{action:'vote',target:1}];
        else pair.room.window_id='4';
        queue.reconcileObserved(pair);
        assert.equal(await first,confirmed);
        assert.equal(queue.hasPending,false);
        assert.equal(updates.at(-1)[1],confirmed?'accepted':'unknown');
        const lateReceipt=updates.at(-1)[4];

        pair.room.window_id='4';hand.submitted=[];
        const next=queue.submit(vote,{target:null});
        await new Promise(setImmediate);
        const previousUpdates=updates.length;
        if(timing==='verification')verification.resolve(pair);
        else if(confirmed)requests[0].receipt.reject(new GameError('timeout'));
        else requests[0].receipt.resolve();
        await new Promise(setImmediate);
        assert.deepEqual(await lateReceipt,timing==='receipt' && !confirmed ? {state:'accepted'} : undefined);
        assert.equal(updates.length,previousUpdates);
        assert.equal(queue.hasPending,true);
        assert.equal(refreshes,timing==='verification'?1:0);
        requests[1].receipt.resolve();
        assert.equal(await next,true);
        assert.deepEqual(requests.map(r=>[r.data.window_id,r.data.sequence]),[['3','7'],['4','8']]);
    }
});

test('new private skill choices confirm a neutralized interrupt and release the same-window handoff',async()=>{
    const skill={action:'use_skill',skill:'duel',skill_instance_id:'16',min_targets:1,max_targets:1,candidates:[1,2]};
    const handoff={action:'end_speech'};
    const choice={kind:'skill_choice',window_id:'9',skill:'duel',skill_instance_id:'16',targets:[1]};
    for(const duringRefresh of [false,true]){
        const hand={last_sequence:'6',submitted:[],knowledge:[choice]};
        const pair={room:{room_id:'1',game_id:'2',window_id:'9',running:true,current_game:{phase:'day_speech'}},
            self:{private_stream_id:'5',actions:[skill,handoff],current_game:hand}};
        const writes=[], receipt=Promise.withResolvers(), refreshed=Promise.withResolvers(), reading=Promise.withResolvers();
        const q=new ActionQueue({feed:{pair},settings:{retries:0},request:(_op,{data})=>{
            writes.push(data);return data.action==='end_speech' ? Promise.resolve() : receipt.promise;
        },refreshPair:()=>{reading.resolve();return refreshed.promise;}},()=>{},undefined,true);
        const submitted=q.submit(skill,{targets:[1]});
        await new Promise(setImmediate);
        hand.last_sequence=writes[0].sequence;
        hand.knowledge.push({...choice,targets:[2]},{...choice,window_id:'8'},{...choice,skill_instance_id:'17'});
        q.reconcileObserved(pair);
        assert.ok(q.hasPending,'old matching knowledge and unrelated new choices cannot settle this write');
        if(duringRefresh){receipt.reject(new GameError('timeout'));await reading.promise;}
        hand.knowledge.push(choice);
        if(duringRefresh)refreshed.resolve(pair);else q.reconcileObserved(pair);
        assert.equal(await submitted,true);
        assert.equal(await q.submit(handoff,{}),true);
        assert.deepEqual(writes.map(w=>w.action),['use_skill','end_speech']);
        receipt.resolve();
    }
});

for(const consumed of [false,true]) test('a reopened night skill releases an invalid selection when a helper leaves '+
    (consumed ? 'after the write' : 'before the write reaches the server'),async()=>{
    const skill={action:'use_skill',skill:'cooperative_poison',skill_instance_id:'8',min_targets:1,max_targets:1,
        candidates:[0,1],helper_count:1,helpers:[2,3]};
    const hand={last_sequence:'4',submitted:[]},pair={room:{room_id:'1',game_id:'2',window_id:'3',version:'9',running:true,current_game:{phase:'night_actions'}},
        self:{private_stream_id:'7',actions:[skill],current_game:hand}};
    const first=Promise.withResolvers(),writes=[],updates=[];
    const queue=new ActionQueue({feed:{pair},request:(_op,{data})=>{
        writes.push(data);return writes.length===1 ? first.promise : Promise.resolve();
    }},(...update)=>updates.push(update),undefined,true);
    const pending=queue.submit(skill,{targets:[1],helpers:[2]});
    await new Promise(setImmediate);
    const reopened={...skill,helpers:[3]};
    pair.self.actions=[reopened];
    for(const version of ['8','9']){
        pair.room.version=version;
        queue.reconcileObserved(pair);
        assert.ok(queue.hasPending,'a snapshot at or before dispatch cannot retire the write');
    }
    pair.room.version='10';
    if(consumed)hand.last_sequence=writes[0].sequence;
    queue.reconcileObserved(pair);
    assert.equal(await pending,false);
    assert.equal(queue.hasPending,false);
    assert.equal(updates.at(-1)[1],'skill_reopened');
    const late=updates.at(-1)[4];
    assert.equal(queue.takeReopenedAction(pair),true);
    assert.equal(queue.takeReopenedAction(pair),false);
    assert.equal(await queue.submit(reopened,{targets:[1],helpers:[3]}),true);
    if(consumed)first.resolve({ok:true});
    else first.reject(new GameError('invalid_target',{ok:false}));
    assert.deepEqual(await late,consumed ? {state:'accepted'} : {state:'failed',code:'invalid_target'});
    assert.deepEqual(writes.map(w=>[w.sequence,w.helpers]),[['5',[2]],['6',[3]]]);
});

test('a timed-out interrupt settles from its own late reply and releases the handoff in the same window',async t=>{
    let wire;
    const original=globalThis.WebSocket;
    globalThis.WebSocket=class {
        constructor(){wire=this;}
        send(text){this.last=JSON.parse(text);}
        close(){}
    };
    t.after(()=>{globalThis.WebSocket=original;});
    const settings={timeout:60,retries:0};
    const connection=new Connection('ws://local',settings,()=>{},()=>{});
    const emit=message=>wire.onmessage({data:JSON.stringify(message)});
    emit({event:'hello',connection_id:'0',max_message_bytes:8192,max_chat_bytes:2048,max_chat_codepoints:500});
    await connection.hello;
    t.after(()=>connection.close());
    const skill={action:'use_skill',skill:'duel',skill_instance_id:'16',min_targets:1,max_targets:1,candidates:[1]};
    const handoff={action:'end_speech'};
    for(const [ok,replay] of [[true,false],[false,false],[true,true]]){
        const hand={last_sequence:null,submitted:[]};
        const pair={room:{room_id:'1',game_id:'2',window_id:'9',running:true,current_game:{phase:'day_speech'}},
            self:{private_stream_id:'5',actions:[skill,handoff],current_game:hand}};
        const updates=[],sends=[];
        const q=new ActionQueue({connection,feed:{pair},settings:{...settings,retries:Number(replay)},
            request:(...args)=>{
                const result=connection.send(...args);
                sends.push(wire.last);
                return result;
            },refreshPair:async()=>{
                if(!replay || sends.length===2)hand.last_sequence=sends.at(-1).data.sequence;
                return pair;
            }},(...args)=>updates.push(args),undefined,true);
        const submitted=q.submit(skill,{targets:[1]});
        await new Promise(setImmediate);
        const first=wire.last;
        // The sequence alone cannot confirm which skill or target was accepted.
        assert.equal(await submitted,false);
        assert.ok(q.hasPending);
        if(replay){
            assert.equal(sends.length,2);
            assert.deepEqual(sends[1].data,first.data);
            emit({op:'game_request',request_id:sends[1].request_id,ok:false,error:'invalid_target'});
            assert.ok(q.hasPending);
        }
        emit({op:'game_request',request_id:first.request_id,ok,error:ok ? undefined : 'invalid_target'});
        assert.equal(q.hasPending,false);
        assert.deepEqual(updates.at(-1).slice(1,3),ok ? ['accepted',undefined] : ['failed','invalid_target']);
        const next=q.submit(handoff,{});
        await new Promise(setImmediate);
        assert.equal(wire.last.data.action,'end_speech');
        emit({op:'game_request',request_id:first.request_id,ok:true});
        assert.ok(q.hasPending);
        emit({op:'game_request',request_id:wire.last.request_id,ok:true});
        assert.equal(await next,true);
    }
    // Distinguish a server rejection of one send from a transport timeout of another.
    for(const scenario of ['busy then late rejection','late acceptance','retired acceptance','both rejected']){
        const pair={room:{room_id:'1',game_id:'2',window_id:'9',running:true,current_game:{phase:'day_speech'}},
            self:{private_stream_id:'5',actions:[skill,handoff],current_game:{last_sequence:null,submitted:[]}}};
        const writes=[],updates=[],retry=Promise.withResolvers();
        const q=new ActionQueue({connection,feed:{pair},settings:{...settings,retries:1},
            request:(...args)=>{
                const reply=connection.send(...args);
                writes.push(wire.last);
                if(writes.length===2)retry.resolve();
                return reply;
            },refreshPair:async()=>{
                if(writes.length>1)throw new GameError('timeout');
                return pair;
            }},(...args)=>updates.push(args),undefined,true);
        const sendReply=(index,error)=>emit({op:'game_request',request_id:writes[index].request_id,ok:!error,error});
        const first=q.submit(skill,{targets:[1]});
        await new Promise(setImmediate);
        const busy=scenario==='busy then late rejection';
        if(busy)sendReply(0,'busy');
        await retry.promise;
        assert.deepEqual(writes[1].data,writes[0].data);
        if(!busy)sendReply(1,'invalid_target');
        assert.equal(await first,false);
        const late=updates.at(-1)[4];
        assert.equal(updates.at(-1)[1],'unknown');
        assert.ok(q.hasPending && late);
        if(scenario==='retired acceptance'){pair.room.window_id='10';q.releaseExpired(pair);}
        if(busy)sendReply(1,'invalid_target');
        else sendReply(0,scenario==='both rejected'?'wrong_phase':undefined);
        const expected=busy || scenario==='both rejected' ? {state:'failed',code:'invalid_target'} : {state:'accepted'};
        assert.deepEqual(await late,expected);
        await new Promise(setImmediate);
        assert.equal(q.hasPending,false);
        if(scenario!=='retired acceptance')assert.deepEqual(updates.at(-1).slice(1,3),[expected.state,expected.code]);
        assert.equal(writes.length,2);
    }
});

test('each queued chat has its own receipt and an inconclusive history keeps the original request', async () => {
    const chat={action:'game_chat',channel:'game'};
    const pair={room:{room_id:'0',game_id:'0',window_id:'1',running:true,public_seq:'0'},
        self:{user_id:'0',private_stream_id:'1',private_seq:'0',actions:[chat],chat:{game:'write'},current_game:{last_sequence:null,submitted:[]}}};
    const calls=[], history=[], updates=[];
    const client={endpoint:'ws://local',credentials:{user_id:'0',recordingKey:'chat-series'},settings:{retries:1},feed:{pair,deadline:null},
        request:async (op,{data},progress)=>{
            calls.push(data); progress(true); await Promise.resolve(); progress(false);
            pair.self.current_game.last_sequence=data.sequence;
            if(data.text==='第三条') throw new GameError('timeout');
        },recover:async()=>{},refreshPair:async()=>pair,history:async()=>history};
    const queue=new ActionQueue(client,(key,state)=>updates.push(state),()=>history);
    const send=text=>queue.submit(chat,{text});
    assert.deepEqual(await Promise.all([send('第一条'),send('第二条')]),[true,true]);
    assert.deepEqual(calls.map(v=>[v.text,v.sequence]),[['第一条','0'],['第二条','1']]);
    const match={event:'chat',sender:'0',window_id:'1',text:'第三条',channel:'game',seq:'7'};
    history.push({stream:'public',event:match});
    assert.equal(await send('第三条'),false);
    assert.equal(queue.hasPending,true);
    await send('第三条'); await queue.verify();
    assert.equal(updates.at(-1),'unknown');
    queue.releaseExpired(pair);
    assert.equal(queue.hasPending,true);
    assert.equal(calls.length,3);
    for (const change of [{sender:'1'},{window_id:'2'},{decision_id:'11'},{channel:'faction'},{text:'相似的句子'}]) {
        history.push({stream:'public',event:{...match,seq:'8',...change}});
        queue.reconcileObserved(pair);
        assert.equal(queue.hasPending,true);
    }
    pair.self.current_game.last_sequence='1';
    history.push({stream:'public',event:{...match,seq:'9'}});
    queue.reconcileObserved(pair);
    assert.equal(queue.hasPending,false); assert.equal(updates.at(-1),'accepted');
    assert.equal(calls.length,3);
});

test('a hosted wolf can pass after its chat sequence is consumed but its echo cannot be recovered', async () => {
    const chat = {action:'game_chat',channel:'faction'}, pass = {action:'pass',scope:'remaining'};
    const attack = {action:'use_skill',skill:'wolf_attack',skill_instance_id:'12',min_targets:1,max_targets:1,candidates:[2]};
    const hand = {last_sequence:'3',submitted:[]};
    const pair = {room:{room_id:'1',game_id:'2',window_id:'3',version:'10',current_game:{phase:'night_actions'},running:true},
        self:{user_id:'1',private_stream_id:'5',private_seq:'7',actions:[attack,pass,chat],chat:{faction:'write'},current_game:hand}};
    const writes = [];
    const delayedReply = Promise.withResolvers();
    const client = {feed:{pair},settings:{timeout:50,retries:0},refreshPair:async () => pair,
        connection:{limits:{codepoints:500,chatBytes:2048},retiredReceipt:() => delayedReply.promise},
        recover:async () => {}, history:async () => [],
        request:async (_op,{data},progress) => {
            writes.push(data);
            hand.last_sequence = data.sequence;
            if (data.action === 'game_chat') {
                progress(true,{connection_id:'1',request_id:'0'});
                throw new GameError('timeout');
            }
            return {ok:true};
        }};
    const queue = new ActionQueue(client,() => {},() => [],true);
    const discussion = queue.submitTracked(chat,{text:'今晚先观察'},{batchId:'discussion',index:0});
    await discussion.finished;
    assert.equal(discussion.receipt().state,'unknown');
    queue.reconcileObserved(pair);
    const receipt = discussion.receipt();
    assert.equal(receipt.state,'unknown');
    assert.equal(await queue.submit(pass,{}),true,'the retired private message must not block an independent night action');
    assert.deepEqual(writes.map(write => [write.action,write.sequence]),[['game_chat','4'],['pass','5']]);
    delayedReply.resolve({ok:true});
    assert.deepEqual(await receipt.lateReceipt,{state:'accepted'});
});

test('a withdrawn collaboration channel releases only its own write after the replay is rejected',async()=>{
    const chat=id=>({action:'game_chat',channel:'collaboration',decision_id:id});
    const first=chat('10'), second=chat('11'), writes=[], replies=[];
    const pair={room:{room_id:'1',game_id:'2',window_id:'3',version:'9',running:true},
        self:{private_stream_id:'4',private_seq:'5',actions:[first,second],chat:{collaboration:'write'},
            current_game:{last_sequence:'7',submitted:[]}}};
    const client={feed:{pair},settings:{retries:1},refreshPair:async()=>pair,
        connection:{limits:{codepoints:500,chatBytes:2048},retiredReceipt:()=>{
            const reply=Promise.withResolvers();
            replies.push(reply);
            return reply.promise;
        }},
        request:async(_op,{data},progress)=>{
            writes.push(data);
            progress(true,{connection_id:'1',request_id:String(writes.length)});
            if(writes.length===1)throw new GameError('timeout');
            if(writes.length===2){
                replies[1].resolve({ok:false,error:'wrong_phase'});
                throw new GameError('wrong_phase',{ok:false});
            }
            return replies[2].promise;
        }};
    const queue=new ActionQueue(client,()=>{},undefined,true);
    const original=queue.submitTracked(first,{text:'第一组'},{batchId:'original',index:0});
    assert.equal(await original.finished,false);
    pair.self.actions=[second];
    queue.reconcileObserved(pair);
    assert.ok(queue.hasPending,'an old hand cannot retire the original chat');
    pair.room.version='10';
    queue.reconcileObserved(pair);
    assert.equal(queue.hasPending,false);
    const receipt=original.receipt();
    assert.equal(receipt.state,'action_invalidated');
    const next=queue.submitTracked(second,{text:'第二组'},{batchId:'next',index:0});
    await new Promise(setImmediate);
    replies[0].resolve({ok:false,error:'forbidden'});
    assert.deepEqual(await receipt.lateReceipt,{state:'failed',code:'wrong_phase'});
    assert.ok(queue.hasPending,'the late reply must not settle a different channel');
    replies[2].resolve({ok:true});
    assert.equal(await next.finished,true);
    assert.deepEqual(writes.map(w=>[w.decision_id,w.sequence]),[['10','8'],['10','8'],['11','9']]);
});

test('identical chats need distinct echoes even across an intervening write', async () => {
    const chat={action:'game_chat',channel:'faction'};
    for(const rejected of [true,false]){
        const pair={room:{room_id:'1',game_id:'2',window_id:'3',running:true},self:{user_id:'1',private_stream_id:'4',
            private_seq:'5',actions:[chat],chat:{faction:'write'},current_game:{last_sequence:null,submitted:[]}}};
        const rows=[],states=[],reply=Promise.withResolvers(),sent=Promise.withResolvers();
        let sends=0;
        const client={feed:{pair},request:async()=>{
            if(++sends===3){sent.resolve();return reply.promise;}
            return {ok:true};
        }};
        const queue=new ActionQueue(client,(_key,state)=>states.push(state),()=>rows,true);
        const send=text=>queue.submit(chat,{text});
        assert.equal(await send('同意'),true);
        assert.equal(await send('另一个目标'),true);
        const second=send('同意');
        await sent.promise;
        const echo=seq=>({stream:'private',event:{event:'chat',seq,sender:'1',window_id:'3',channel:'faction',text:'同意'}});
        rows.push(echo('6'),echo('6')); // The live and replay copies identify the same event.
        queue.reconcileObserved(pair);
        assert.equal(queue.hasPending,true);
        if(rejected)reply.reject(new GameError('forbidden'));
        else {
            rows.push(echo('8'));
            queue.reconcileObserved(pair);
            assert.equal(queue.hasPending,false);
            reply.resolve({ok:true});
        }
        assert.equal(await second,!rejected);
        assert.equal(states.at(-1),rejected?'failed':'accepted');
    }
});

test('human echo reconciliation never retries or counts an earlier identical message twice', async () => {
    const chat={action:'game_chat',channel:'game'};
    const pair={room:{room_id:'1',game_id:'2',window_id:'3',running:true,version:'8',public_seq:'5'},
        self:{user_id:'1',private_stream_id:'4',actions:[chat],chat:{game:'write'},current_game:{last_sequence:null,submitted:[]}}};
    const rows=[],states=[];
    let writes=0, refreshes=0;
    const client={feed:{pair},settings:{retries:2},request:async()=>{
        if (++writes===1) return {ok:true};
        throw new GameError('timeout');
    },refreshPair:async()=>{
        if (++refreshes===1) throw new GameError('timeout');
        return pair;
    }};
    const queue=new ActionQueue(client,(_key,state)=>states.push(state),()=>rows);
    assert.equal(await queue.submit(chat,{text:'同意'}),true);
    assert.equal(await queue.submit(chat,{text:'同意'}),false);
    const echo=(seq,fields={})=>({stream:'public',event:{event:'chat',seq,sender:'1',window_id:'3',channel:'game',text:'同意',...fields}});
    rows.push(echo('5'),echo('6'),echo('6'),echo('7',{sender:'2'}),echo('8',{window_id:'2'}),echo('9',{channel:'faction'}));
    queue.confirmChatEcho(pair);
    await new Promise(setImmediate);
    assert.equal(queue.pendingState,'unknown');
    assert.deepEqual([writes,refreshes],[2,1]);
    rows.push(echo('10'));
    queue.confirmChatEcho({...pair,self:{...pair.self,private_stream_id:'5'}});
    assert.equal(queue.pendingState,'unknown');
    queue.confirmChatEcho(pair);
    assert.equal(queue.hasPending,false);
    assert.equal(states.at(-1),'accepted');
    assert.deepEqual([writes,refreshes],[2,1]);
});

test('a human draft follows its own late echo without holding up verification or sending again', {timeout:3000}, async () => {
    const chat={action:'game_chat',channel:'faction'};
    const pair={room:{room_id:'1',game_id:'2',window_id:'3',running:true},
        self:{user_id:'1',private_stream_id:'4',private_seq:'0',actions:[chat],chat:{faction:'write'},
            current_game:{last_sequence:null,submitted:[]}}};
    const rows=[], writes=[];
    const client={feed:{pair},settings:{retries:0},request:async(_, {data})=>{
        writes.push(data.text);
        throw new GameError('timeout');
    },refreshPair:async()=>{throw new GameError('timeout');}};
    const queue=new ActionQueue(client,()=>{},()=>rows);
    const first=queue.submitChat(chat,'查验');
    await new Promise(setImmediate);
    assert.equal(queue.pendingState,'unknown');
    assert.ok(first);
    assert.equal(queue.submitChat(chat,'下一条'),undefined);
    await queue.verify();
    assert.equal(queue.acceptedChatId,undefined);
    rows.push({stream:'private',event:{event:'chat',seq:'1',sender:'1',window_id:'3',channel:'faction',text:'查验'}});
    queue.confirmChatEcho(pair);
    assert.equal(queue.acceptedChatId,first);
    const second=queue.submitChat(chat,'下一条');
    assert.ok(second && second!==first);
    await new Promise(setImmediate);
    queue.dismiss();
    assert.equal(queue.acceptedChatId,first);
    assert.equal(queue.hasPending,false);
    assert.deepEqual(writes,['查验','下一条']);
});

async function lostReply(phase,action,args,record,{previous=[],consumed=true,stream='3',ended=false}={}) {
    const hand={last_sequence:'4',submitted:[],knowledge:[...previous]};
    const pair={room:{room_id:'1',game_id:'2',window_id:'9',running:true,current_game:{phase}},
        self:{user_id:'5',private_stream_id:'3',actions:[action],current_game:hand}};
    const writes=[];
    const queue=new ActionQueue({feed:{pair},settings:{retries:0},request:async(_op,{data})=>{
        writes.push(data);
        if (consumed) hand.last_sequence=data.sequence;
        hand.knowledge.push({window_id:'9',...record});
        pair.room.window_id='10';
        pair.self.private_stream_id=stream;
        pair.self.actions=[];
        if (ended) {
            pair.room.running=false;
            delete pair.room.current_game;
            pair.self.last_result=hand;
            delete pair.self.current_game;
        } else pair.room.current_game.phase='last_words';
        throw new GameError('timeout');
    },refreshPair:async()=>pair},()=>{},undefined,true);
    const accepted=await queue.submit(action,args);
    assert.equal(writes.length,1);
    if (accepted) assert.equal(queue.hasPending,false);
    return accepted;
}

test('a lost reply can be verified after the decision or speech window has closed', async () => {
    const decision={action:'decision',decision_id:'32',choices:['accept','reject'],candidates:[0,1],min_targets:1,max_targets:1};
    const targeted={choice:'accept',targets:[0]};
    const accepted={kind:'decision_choice',decision_id:'32',...targeted};
    const skill={skill:'shoot',skill_instance_id:'7'};
    const duel={skill:'awakened_duel',skill_instance_id:'8'};
    const declined={choice:'reject',targets:[]};
    for (const [phase,action,args,record] of [
        ['duel_pursuit',decision,targeted,accepted],
        ['induced_explosion',decision,targeted,accepted],
        ['dream_execution',{...decision,candidates:[],min_targets:0,max_targets:0},declined,{...accepted,...declined}],
        ['death_skill',{...decision,...skill},targeted,{kind:'skill_choice',...skill,targets:[0]}],
        ['death_skill',{...decision,...skill},declined,{...accepted,...skill,...declined}],
        ['day_speech',{...duel,action:'use_skill',candidates:[0,1],min_targets:1,max_targets:1},
            {targets:[0]},{kind:'skill_choice',...duel,targets:[0]}],
    ]) {
        assert.equal(await lostReply(phase,action,args,record),true,phase);
    }
    assert.equal(await lostReply('duel_pursuit',decision,targeted,accepted,{ended:true}),true);
});

test('only a new matching report in the same private stream can confirm a consumed decision', async () => {
    const action={action:'decision',decision_id:'32',choices:['accept','reject'],candidates:[0,1],min_targets:1,max_targets:1};
    const answer={kind:'decision_choice',window_id:'9',decision_id:'32',choice:'accept',targets:[0]};
    const submit=(report,options)=>lostReply('duel_pursuit',action,{choice:'accept',targets:[0]},report,options);
    for (const mismatch of [{targets:[1]},{window_id:'8'},{decision_id:'33'},{choice:'timeout'},{choice:'reject'}])
        assert.equal(await submit({...answer,...mismatch},{previous:[answer]}),false);
    assert.equal(await submit(answer,{consumed:false}),false);
    assert.equal(await submit(answer,{stream:'4'}),false);
});

test('a lost patrol reply requires the chosen direction and a manual selection of this instance', async () => {
    const skill={skill:'patrol',skill_instance_id:'7'};
    const action={action:'decision',decision_id:'32',...skill,choices:['clockwise','counterclockwise']};
    const submit=overrides=>lostReply('death_skill',action,{choice:'clockwise',targets:[]},
        {kind:'skill_choice',...skill,targets:[],direction:'clockwise',...overrides});
    assert.equal(await submit({}),true);
    for (const mismatch of [{skill_instance_id:'8'},{direction:'counterclockwise'},{automatic:true}])
        assert.equal(await submit(mismatch),false);
});

test('a timeout verifies a skill response by decision ID and exact targets even without instance metadata', async () => {
    const action={action:'decision',skill:'shoot',skill_instance_id:'7',decision_id:'32',choices:['accept','reject'],
        candidates:[0,1],min_targets:1,max_targets:1};
    const answer={action:'decision',decision_id:'32',choice:'accept',targets:[0]};
    const hand={last_sequence:null,submitted:[]};
    const pair={room:{room_id:'1',game_id:'2',window_id:'9',running:true,current_game:{phase:'death_skill'}},
        self:{user_id:'5',private_stream_id:'3',actions:[action],current_game:hand}};
    const request=Promise.withResolvers(), refresh=Promise.withResolvers(), reading=Promise.withResolvers();
    const queue=new ActionQueue({feed:{pair},settings:{retries:0},
        request:(_op,{data})=>{hand.last_sequence=data.sequence; return request.promise;},
        refreshPair:()=>{reading.resolve(); return refresh.promise;}},()=>{},undefined,true);
    const submitted=queue.submit(action,{choice:'accept',targets:[0]});
    await new Promise(setImmediate);
    hand.submitted.push({...answer,targets:[1]},{...answer,decision_id:'33'},{...answer,skill_instance_id:'8'});
    queue.reconcileObserved(pair);
    assert.equal(queue.hasPending,true);
    request.reject(new GameError('timeout'));
    await reading.promise;
    hand.submitted.push(answer);
    refresh.resolve(pair);
    assert.equal(await submitted,true);
    assert.equal(queue.hasPending,false);
});

test('a consumed targeted decision with no verifiable target releases the next invitation when its ID closes', async () => {
    const decision=id=>({action:'decision',decision_id:id,choices:['accept'],candidates:[2,3],min_targets:1,max_targets:1});
    const first=decision('10'), next=decision('11'), args={choice:'accept',targets:[2]};
    for (const submitted of [[],[{action:'decision',decision_id:'10',choice:'accept'}]]) {
        const hand={last_sequence:null,submitted:[]};
        const pair={room:{room_id:'1',game_id:'2',window_id:'6',running:true},
            self:{user_id:'5',private_stream_id:'7',current_game:hand,actions:[first,next]}};
        const writes=[], updates=[];
        const client={endpoint:'ws://local',credentials:{user_id:'5',recordingKey:'targeted-'+submitted.length},settings:{retries:1},feed:{pair},
            request:async(op,{data})=>{
                writes.push(data); hand.last_sequence=data.sequence;
                if(data.decision_id==='10'){hand.submitted=submitted;throw new GameError('timeout');}
            },refreshPair:async()=>pair};
        const queue=new ActionQueue(client,(key,state,code)=>updates.push([key,state,code]));
        assert.equal(await queue.submit(first,args),false);
        queue.reconcileObserved(pair);
        assert.equal(queue.hasPending,true);
        pair.self.actions=[next];
        queue.reconcileObserved(pair);
        assert.equal(queue.hasPending,false);
        assert.deepEqual(updates.at(-1),['decision/10','unknown','decision_closed']);
        assert.ok(!updates.some(([key,state])=>key==='decision/10' && state==='accepted'));
        assert.equal(await queue.submit(next,args),true);
        assert.deepEqual(writes.map(w=>[w.decision_id,w.sequence,w.window_id]),[['10','0','6'],['11','1','6']]);
    }
});

for (const failedRefresh of [false,true]) test('a hosted queue releases an old ballot after ' +
    (failedRefresh ? 'the receipt and verification both time out' : 'an inconclusive verification'),async()=>{
    const vote={action:'vote',candidates:[0,1]}, pair={room:{room_id:'0',game_id:'1',window_id:'1',running:true},
        self:{user_id:'1',private_stream_id:'2',actions:[vote],current_game:{last_sequence:null,submitted:[]}}};
    const writes=[];
    const client={endpoint:'ws://local',credentials:{user_id:'1',recordingKey:'lost-bot-'+failedRefresh},settings:{retries:0},feed:{pair},
        request:async (op,{data})=>{writes.push(data);pair.self.current_game.last_sequence=data.sequence;
            if(writes.length===1)throw new GameError('timeout');}, refreshPair:async()=>{
                if(failedRefresh)throw new GameError('timeout');
                return pair;
            }};
    const q=new ActionQueue(client,()=>{});
    assert.equal(await q.submit(vote,{target:1}),false);
    assert.equal(q.acceptedInWindow(pair,'vote'),false);
    q.releaseExpired(pair);assert.equal(q.hasPending,true);
    pair.room.window_id='2';
    q.releaseExpired(pair);assert.equal(q.hasPending,false);
    assert.equal(await q.submit(vote,{target:0}),true);
    assert.equal(q.acceptedInWindow(pair,'vote'),true);
    assert.equal(q.acceptedInWindow({...pair,room:{...pair.room,window_id:'1'}},'vote'),false);
    assert.deepEqual(writes.map(d=>[d.window_id,d.sequence,d.target]),[['1','0',1],['2','1',0]]);
});

test('one board gives consistent evidence to live observation, active checks and restored commands',async t=>{
    const saved=new Map();
    const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
        setItem:(key,value)=>saved.set(key,value),getItem:key=>saved.get(key)??null,removeItem:key=>saved.delete(key),
    }});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,'sessionStorage',previous);else delete globalThis.sessionStorage;});
    for(const scenario of ['accepted','vote_reopened','unused','consumed','speech_ended']){
        for(const mode of ['live','check','restore']){
            saved.clear();
            const speech=scenario==='speech_ended';
            const action=speech?{action:'end_speech'}:{action:'vote',candidates:[0,1,2]};
            const start={room:{room_id:'1',game_id:'2',window_id:'3',running:true,version:'8',current_game:{phase:speech?'day_speech':'exile_vote'}},
                self:{user_id:'1',private_stream_id:'4',actions:[action],current_game:{last_sequence:'5',submitted:[]}}};
            const next=structuredClone(start);
            next.room.version='9';
            next.self.actions=[];
            if(scenario!=='unused' && scenario!=='vote_reopened')next.self.current_game.last_sequence='6';
            if(scenario==='accepted')next.self.current_game.submitted=[{action:'vote',target:1}];
            else if(scenario==='vote_reopened')next.self.actions=[{action:'vote',candidates:[0,2]}];
            else next.room.window_id='4';

            const sent=Promise.withResolvers(), reply=Promise.withResolvers(), writes=[];
            const client={endpoint:'ws://local',credentials:{user_id:'1',recordingKey:'compare'},settings:{retries:1},
                feed:{pair:start},request:(_,{data})=>{writes.push(data.sequence);sent.resolve();return reply.promise;},refreshPair:async()=>next};
            const make=()=>new ActionQueue(client,()=>{},()=>[],true);
            const step={batchId:'first',index:0};
            let queue=make();
            const submission=queue.submitTracked(action,speech?{}:{target:1},step);
            await sent.promise;
            client.feed.pair=next;
            if(mode==='restore'){
                queue=make();
                queue.restore(next,true,()=>true);
                await new Promise(setImmediate);
            } else {
                if(mode==='live')queue.reconcileObserved(next);
                else reply.reject(Object.assign(new GameError('timeout'),{message:''}));
                await submission.finished;
            }
            const label=scenario+'/'+mode;
            assert.equal(queue.hasPending,scenario==='consumed' && mode!=='live',label);
            queue.releaseExpired(next);
            assert.equal(queue.hasPending,false,label);
            const {state,code}=queue.receiptFor(step);
            const expected=scenario==='unused' && mode!=='live'?['failed','stale_window']:
                ['consumed','unused'].includes(scenario)?['unknown','verification_closed']:[scenario,undefined];
            assert.deepEqual([state,code],expected,label);
            assert.deepEqual(writes,['6'],label);
            reply.resolve({ok:true});
            await submission.finished;
        }
    }
});

test('spectator chat cannot enter or leave the queue while settlement changes the audience',async()=>{
    const feed=new RoomFeed('1','2'), writes=[];
    const stamp={room_id:'1',game_id:'3',version:'4',window_id:'5',public_seq:'0',remaining_ms:10000};
    const room=running=>feed.snapshot({...stamp,event:'room_snapshot',running,members:[],configuration:{}});
    const hand=()=>feed.snapshot({...stamp,event:'private_snapshot',user_id:'2',private_stream_id:'6',
        private_seq:'0',actions:[{action:'spectator_chat'}],chat:{spectator:'write'}});
    room(true);
    const tab=chatChannels(hand()).find(tab=>tab.key==='spectator');
    const first=Promise.withResolvers();
    const queue=new ActionQueue({feed,request:(_,{data})=>{writes.push(data.text);return first.promise;}},()=>{});
    const writable=()=>canSend(tab,true,false,feed.spectatorChatPending);
    stamp.version='5';
    room(true);
    assert.equal(writable(),true,'a same-window public update keeps the same audience');
    hand();
    const sent=queue.submit(tab.action,{text:'first'});
    const queued=queue.submit(tab.action,{text:'queued'});
    await new Promise(setImmediate);
    assert.deepEqual(writes,['first']);
    Object.assign(stamp,{version:'6',remaining_ms:null});
    room(false);
    assert.equal(writable(),false);
    assert.equal(queue.submitChat(tab.action,'late'),undefined);
    first.resolve({ok:true});
    assert.equal(await sent,true);
    assert.equal(await queued,false);
    const lobby=chatChannels(hand())[0];
    assert.equal(canSend(lobby,true,false,feed.spectatorChatPending),true);
    assert.equal(await queue.submit(lobby.action,{text:'whole room'}),true);
    assert.deepEqual(writes,['first','whole room']);
});

test('an unresolved spectator chat cannot block a new room, game or private stream',async()=>{
    for(const change of ['room','game','stream'])for(const timing of ['in-flight','unknown']){
        const action={action:'spectator_chat'}, args={text:'同一条消息'};
        const pair={room:{room_id:'1',game_id:'2',window_id:'3',running:true},
            self:{user_id:'9',private_stream_id:'4',actions:[action],chat:{spectator:'write'}}};
        const next=structuredClone(pair);
        if(change==='room')next.room.room_id='5';
        if(change==='game')next.room.game_id='6';
        if(change==='stream')next.self.private_stream_id='7';
        const sent=Promise.withResolvers(), reply=Promise.withResolvers(), states=[];
        let writes=0;
        const client={endpoint:'ws://local',credentials:{recordingKey:'human',user_id:'9'},feed:{pair},
            request:async()=>{if(++writes===1){sent.resolve();return reply.promise;}return {ok:true};},
            refreshPair:async()=>pair};
        const queue=new ActionQueue(client,(_key,state)=>states.push(state));
        const original=queue.submit(action,args);
        await sent.promise;
        if(timing==='unknown'){
            reply.reject(new GameError('timeout'));
            await original;
        }
        queue.restore(pair);
        assert.ok(queue.hasPending,'keep manual verification in the original scope');
        client.feed.pair=next;
        queue.restore(next);
        assert.equal(queue.hasPending,false);
        assert.equal(await queue.submit(action,args),true);
        assert.equal(await original,false);
        const count=states.length;
        reply.resolve({ok:true});
        await new Promise(setImmediate);
        assert.equal(states.length,count,'a retired receipt must not publish over the new game');
        assert.equal(states.at(-1),'accepted');
        assert.equal(writes,2);
    }
});

test('an old history read cannot replace the pending step on a newer connection',async t=>{
    const saved=new Map(), previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
        setItem:(key,value)=>saved.set(key,value),getItem:key=>saved.get(key)??null,removeItem:key=>saved.delete(key),
    }});
    t.after(()=>{if(previous)Object.defineProperty(globalThis,'sessionStorage',previous);else delete globalThis.sessionStorage;});
    const chat={action:'game_chat',channel:'game'}, end={action:'end_speech'};
    const pair={room:{room_id:'1',game_id:'2',window_id:'3',running:true,public_seq:'12'},
        self:{user_id:'9',private_stream_id:'4',actions:[chat,end],chat:{game:'write'},current_game:{last_sequence:null,submitted:[]}}};
    const next=structuredClone(pair);
    next.room.public_seq='13';
    next.self.current_game.last_sequence='0';
    const rows=[{stream:'public',event:{event:'chat',channel:'game',seq:'13',sender:'9',text:'原文',window_id:'3'}}];
    const reading=Promise.withResolvers(), history=Promise.withResolvers(), sent=Promise.withResolvers(), reply=Promise.withResolvers();
    const old={endpoint:'ws://local',credentials:{recordingKey:'R',user_id:'9'},feed:{pair},settings:{retries:0},
        request:async()=>{throw new GameError('timeout');},refreshPair:async()=>next,recover:async()=>{},
        history:()=>{reading.resolve();return history.promise;}};
    const first=new ActionQueue(old,()=>{},()=>[],true);
    const original=first.submitTracked(chat,{text:'原文'},{batchId:'A',index:0});
    await reading.promise;
    old.feed=null;
    const client={...old,feed:{pair:next},request:()=>{sent.resolve();return reply.promise;}};
    const second=new ActionQueue(client,()=>{},()=>rows,true);
    second.restore(next,true,()=>true);
    await new Promise(setImmediate);
    const handoff=second.submitTracked(end,{},{batchId:'A',index:1});
    await sent.promise;
    const key=[...saved.keys()].find(k=>k.startsWith('["lycan:pending",'));
    const current=saved.get(key);
    assert.equal(JSON.parse(current).step.index,1);
    history.resolve(rows);
    await original.finished;
    assert.equal(saved.get(key),current);
    reply.resolve({ok:true});
    assert.ok(await handoff.finished);
});

test('a held AI seat serializes its own submissions without blocking a different seat', {timeout:3000}, async () => {
    const log=[];
    let release;
    const held=new Promise(resolve=>{release=resolve;});
    const chat={action:'game_chat',channel:'game'};
    function seat(user_id) {
        const pair={room:{room_id:'1',game_id:'7',window_id:'8',running:true,public_seq:'0',members:[]},
            self:{user_id,private_stream_id:user_id,private_seq:'0',actions:[chat],chat:{game:'write'},current_game:{last_sequence:null,submitted:[]}}};
        const client={endpoint:'ws://local',credentials:{user_id,recordingKey:user_id},settings:{retries:0},feed:{pair,deadline:null},
            async request(op,{data}) {
                log.push([user_id,data.sequence]);
                if(user_id==='1' && data.sequence==='0') await held;
                return {ok:true};
            }};
        return new ActionQueue(client,()=>{},undefined,true);
    }
    const a=seat('1'), b=seat('2');
    const first=a.submit(chat,{text:'第一条'}), second=a.submit(chat,{text:'第二条'});
    assert.equal(await b.submit(chat,{text:'其他席'}),true);
    assert.deepEqual(log,[['1','0'],['2','0']]);
    release();
    assert.deepEqual(await Promise.all([first,second]),[true,true]);
    assert.deepEqual(log.at(-1),['1','1']);
});

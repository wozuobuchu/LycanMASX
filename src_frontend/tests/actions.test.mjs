import assert from 'node:assert/strict';
import test from 'node:test';
import { ActionQueue, allowed, chatText } from '../src/protocol/actions.ts';
import { GameError } from '../src/protocol/messages.ts';
import { roomResult } from '../src/protocol/room-result.ts';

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
    await Promise.all([queue.submit(vote,{target:0}),queue.submit(chat,{text:'同一序列'})]);
    assert.deepEqual(calls.map(d=>[d.action,d.sequence]),[['vote','0'],['vote','0'],['game_chat','1']]);
    assert.equal(refreshes,1);
    assert.equal(states.at(-1)[1],'accepted');
    c.settings.retries=0; timeouts=2;
    await queue.submit(vote,{target:null});
    assert.equal(calls.length,4); assert.equal(states.at(-1)[2],'retry_exhausted');
    pair.self.actions=[];
    await queue.submit(vote,{target:1});
    assert.equal(calls.length,4); assert.equal(states.at(-1)[2],'wrong_phase');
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

test('a consumed targeted decision with no verifiable target releases the next invitation when its ID closes', async () => {
    const decision=id=>({action:'decision',decision_id:id,choices:['accept'],candidates:[2,3],min_targets:1,max_targets:1});
    const first=decision('10'), next=decision('11'), args={choice:'accept',targets:[2]};
    for (const submitted of [[],[{action:'decision',decision_id:'10',choice:'accept'}]]) {
        const hand={last_sequence:null,submitted:[]};
        const pair={room:{room_id:'1',game_id:'2',window_id:'6',running:true},
            self:{user_id:'5',private_stream_id:'7',current_game:hand,actions:[first,next]}};
        const writes=[], updates=[];
        const client={endpoint:'ws://local',credentials:{user_id:'5',recordingKey:'targeted'},settings:{retries:1},feed:{pair},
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
    const client={endpoint:'ws://local',credentials:{user_id:'1',recordingKey:'lost-bot'},settings:{retries:0},feed:{pair},
        request:async (op,{data})=>{writes.push(data);pair.self.current_game.last_sequence=data.sequence;
            if(writes.length===1)throw new GameError('timeout');}, refreshPair:async()=>{
                if(failedRefresh)throw new GameError('timeout');
                return pair;
            }};
    const q=new ActionQueue(client,()=>{});
    assert.equal(await q.submit(vote,{target:1}),false);
    q.releaseExpired(pair);assert.equal(q.hasPending,true);
    pair.room.window_id='2';
    q.releaseExpired(pair);assert.equal(q.hasPending,false);
    assert.equal(await q.submit(vote,{target:0}),true);
    assert.deepEqual(writes.map(d=>[d.window_id,d.sequence,d.target]),[['1','0',1],['2','1',0]]);
});

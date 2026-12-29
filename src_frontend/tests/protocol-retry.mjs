import assert from 'node:assert/strict';
import test from 'node:test';
import { ActionQueue, sequenceConsumed } from '../src/protocol/actions.ts';
import { deliveryError } from '../src/protocol/actions/delivery.ts';
import { deadlineResult } from '../src/protocol/actions/reconciliation.ts';
import { RetryRound } from '../src/protocol/actions/retry.ts';
import { Connection } from '../src/protocol/connection.ts';
import { GameError } from '../src/protocol/messages.ts';
import { Reconnect } from '../src/session/reconnect.ts';

const step = {batchId:'ballot',index:2};
const ballot = {action:'vote',candidates:[1,2,null]};
const flush = () => new Promise(setImmediate);
const malformed = ['',false,undefined,true,0,'00','-1','1e0','18446744073709551616',[],{}];

function seat(retries = 0) {
    const pair = {room:{room_id:'1',game_id:'2',window_id:'3',version:'4',running:true},
        self:{user_id:'8',private_stream_id:'5',actions:[ballot],current_game:{last_sequence:'7',submitted:[]}}};
    const writes = [], checks = [], issues = [];
    const client = {settings:{retries},feed:{pair},request:async (_,{data}) => {
        writes.push(data);
        throw new GameError('busy');
    },refreshPair:async () => {
        checks.push(writes.length);
        pair.room.version = String(Number(pair.room.version)+1);
        return pair;
    }};
    let active = true;
    const queue = new ActionQueue(client,() => issues.push(queue.communicationIssue),undefined,true,() => active);
    return {client,pair,queue,writes,checks,issues,start:() => queue.submitTracked(ballot,{target:2},step),revoke:() => active = false};
}

test('only a local timeout leaves a missing reply, and one missing reply blocks a definitive deadline rejection',() => {
    const {pair} = seat();
    const intent = {room:'1',game:'2',window:'3',running:true,stream:'5',before:'7',sequence:'8'};
    for (const serverReply of [false,true]) {
        const error = new GameError('timeout',serverReply ? {ok:false} : {});
        const failure = deliveryError(error,true,false);
        assert.deepEqual(failure,{kind:'probe',code:'timeout',missing:!serverReply});
        const outcome = deadlineResult(intent,pair,true,failure.missing);
        assert.deepEqual(outcome,serverReply ? {state:'failed',code:'deadline_passed'} :
            {state:'unknown',code:'verification_closed'});
    }
});

test('a recalibrated probe keeps its rejection evidence and a retired round never expires again',t => {
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    t.mock.method(performance,'now',() => Date.now());
    const client = {feed:{deadline:1100},settings:{retries:1}}, expired = [];
    const round = new RetryRound(client,rejected => expired.push(rejected));
    assert.equal(round.afterSend('timeout'),false);
    round.rejected();
    client.feed.deadline = 1500;
    round.recalibrate();
    t.mock.timers.tick(499);
    assert.deepEqual(expired,[]);
    t.mock.timers.tick(1);
    assert.deepEqual(expired,[true]);
    const next = new RetryRound(client,rejected => expired.push(rejected));
    client.feed.deadline = 2000;
    next.watchDeadline(false);
    next.cancel();
    t.mock.timers.tick(500);
    assert.deepEqual(expired,[true]);
});

test('each hosted round probes before replay, preserves the wire step and backs off independently',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    for (const retries of [2,0]) {
        const {client,pair,queue,writes,checks,issues,start} = seat(retries);
        const command = start(), id = command.receipt().id;
        const delays = [1000,2000,4000,8000,8000];
        for (const [index,delay] of delays.entries()) {
            await flush();
            const count = (index+1)*(1+retries);
            assert.equal(writes.length,count);
            assert.equal(queue.communicationIssue,'busy');
            assert.equal(queue.hasPending,true);
            assert.equal(queue.receiptFor(step).id,id);
            assert.equal(queue.submitTracked(ballot,{target:2},step),undefined);
            queue.reconcileObserved(pair);
            await queue.verify();
            t.mock.timers.tick(delay-1);
            await flush();
            assert.equal(writes.length,count);
            assert.equal(checks.length,count-1);
            if (!index) {
                const other = seat();
                other.client.request = async () => ({ok:true});
                assert.equal(await other.start().finished,true);
            }
            if (index === delays.length-1) client.request = async (_,{data}) => {
                writes.push(data);
                return {ok:true};
            };
            t.mock.timers.tick(1);
        }
        assert.equal(await command.finished,true);
        assert.equal(queue.hasPending,false);
        assert.equal(issues.at(-1),undefined);
        assert.equal(writes.length,delays.length*(1+retries)+1);
        assert.deepEqual(checks,writes.slice(1).map((_,i) => i+1));
        for (const data of writes) assert.deepEqual(data,{action:'vote',target:2,game_id:'2',window_id:'3',sequence:'8'});
        const receipt = command.receipt();
        assert.deepEqual([receipt.id,receipt.step,receipt.transportIssue,receipt.protocolCheck.replays],[id,step,'busy',writes.length-1]);
    }
});

test('a failed probe and incomplete history cannot authorize a replay, even on a quiet socket',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {client,writes,pair,start,queue} = seat();
    client.request = async (_,{data}) => {
        writes.push(data);
        throw new GameError('invalid_reply');
    };
    let probes = 0;
    client.refreshPair = async () => {
        if (++probes === 1) throw new GameError('timeout');
        client.historyPending = probes === 2;
        return pair;
    };
    const command = start();
    await flush();
    assert.equal(queue.communicationIssue,'invalid_reply');
    for (const delay of [1000,2000]) {
        t.mock.timers.tick(delay);
        await flush();
        assert.equal(writes.length,1);
        assert.equal(queue.communicationIssue,'timeout');
    }
    pair.self.current_game = {last_sequence:'8',submitted:[{action:'vote',target:2}]};
    t.mock.timers.tick(4000);
    assert.equal(await command.finished,true);
    assert.equal(probes,3);
    assert.equal(writes.length,1);
    assert.equal(queue.communicationIssue,undefined);
});

test('malformed command sequence evidence neither confirms nor replays a busy write',async () => {
    for (const last of malformed) {
        const {client,pair,queue,start,writes} = seat(2);
        const hand = pair.self.current_game;
        hand.last_sequence = '0';
        client.refreshPair = async () => {
            pair.room.version = '5';
            hand.last_sequence = last;
            return pair;
        };
        const command = start();
        await flush();
        assert.equal(writes.length,1);
        assert.equal(await command.finished,false);
        const receipt = command.receipt();
        assert.deepEqual([receipt.state,receipt.code,receipt.sequence],['unknown','unconfirmed','1']);
        assert.equal(receipt.protocolCheck,undefined);
        assert.equal(sequenceConsumed('0',last),false);
        assert.equal(sequenceConsumed(last,'1'),false);
        hand.submitted = [{action:'vote',target:2}];
        queue.reconcileObserved(pair);
        assert.equal(queue.hasPending,true);
        hand.last_sequence = '1';
        pair.room.version = '6';
        queue.reconcileObserved(pair);
        assert.equal(command.receipt().state,'accepted');
        assert.equal(writes.length,1);
        assert.equal(queue.hasPending,false);
    }
});

test('an invalid initial watermark holds a draft until a legal sequence can be allocated',async () => {
    for (const last of malformed) {
        const {client,pair,queue,start,writes} = seat();
        pair.self.current_game.last_sequence = last;
        queue.observeSequence(pair,last);
        client.request = async (_,{data}) => { writes.push(data); return {ok:true}; };
        const command = start();
        assert.equal(await command.finished,false);
        queue.reconcileObserved(pair);
        assert.equal(command.receipt().state,'unknown');
        assert.equal(command.receipt().sequence,undefined);
        assert.equal(writes.length,0);
        assert.equal(queue.hasPending,true);
        pair.self.current_game.last_sequence = null;
        pair.room.version = '5';
        queue.reconcileObserved(pair);
        await flush();
        assert.equal(command.receipt().state,'accepted');
        assert.deepEqual(writes.map(w => w.sequence),['0']);
        assert.equal(queue.hasPending,false);
    }
});

test('a restored write waits for a valid private watermark before resending the original payload',async () => {
    const {client,pair,queue,start,writes} = seat();
    client.endpoint = 'ws://local';
    client.credentials = {user_id:'8',recordingKey:'bad-watermark'};
    pair.self.current_game.last_sequence = '0';
    const command = start();
    await flush();
    queue.suspend();
    await command.finished;
    pair.self.current_game.last_sequence = false;
    pair.room.version = '5';
    const restored = new ActionQueue(client,() => {},undefined,true,() => true,queue);
    restored.restore(pair,true,() => true);
    await flush();
    assert.equal(restored.pendingState,'unknown');
    assert.equal(writes.length,1);
    pair.self.current_game.last_sequence = '0';
    pair.room.version = '6';
    client.request = async (_,{data}) => { writes.push(data); return {ok:true}; };
    restored.reconcileObserved(pair);
    await flush();
    assert.equal(restored.takeRestoredWrite(pair).state,'accepted');
    assert.deepEqual(writes,[writes[0],writes[0]]);
});

test('an invalid watermark at the probe deadline cannot prove rejection',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {client,pair,queue,start,writes} = seat();
    client.feed.deadline = performance.now()+1000;
    pair.self.current_game.last_sequence = '0';
    const command = start();
    await flush();
    delete pair.self.current_game.last_sequence;
    client.feed.deadline = 0;
    queue.releaseExpired(pair);
    assert.equal(await command.finished,false);
    assert.deepEqual([command.receipt().state,command.receipt().code],['unknown','verification_closed']);
    assert.equal(writes.length,1);
    assert.equal(queue.hasPending,false);
});

test('live evidence cancels a pending probe and distinguishes an expired window from an unconfirmed result',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    for (const outcome of ['unused','consumed','accepted','invalidated']) {
        const {pair,queue,start,writes,checks} = seat();
        const command = start();
        await flush();
        if (outcome === 'consumed' || outcome === 'accepted') pair.self.current_game.last_sequence = '8';
        if (outcome === 'accepted') pair.self.current_game.submitted = [{action:'vote',target:2}];
        else if (outcome === 'invalidated') pair.self.actions = [{...ballot,candidates:[1,null]}];
        else pair.room.window_id = '4';
        queue.reconcileObserved(pair);
        assert.equal(await command.finished,outcome === 'accepted');
        const {state,code,transportIssue} = command.receipt();
        const expected = {unused:['failed','stale_window'],consumed:['unknown','verification_closed'],
            accepted:['accepted',undefined],invalidated:['vote_reopened',undefined]};
        assert.deepEqual([state,code],expected[outcome]);
        assert.equal(transportIssue,'busy');
        assert.equal(queue.communicationIssue,undefined);
        t.mock.timers.tick(8000);
        await flush();
        assert.deepEqual([writes.length,checks.length],[1,0]);
    }
});

test('late rejection from the preceding round cannot retire the active send, but its success settles the intent',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    for (const accepted of [true,false]) {
        const {client,queue,start,writes} = seat();
        const retired = Promise.withResolvers(), current = Promise.withResolvers();
        let late;
        client.connection = {retiredReceipt:(id,_,receive) => {
            if (id.request_id === '1') { late = receive; return retired.promise; }
            return current.promise;
        }};
        client.request = async (_,{data},progress) => {
            writes.push(data);
            progress(true,{connection_id:'1',request_id:String(writes.length)});
            if (writes.length === 1) throw new GameError('timeout');
            return current.promise;
        };
        const command = start();
        await flush();
        t.mock.timers.tick(1000);
        await flush();
        assert.equal(writes.length,2);
        const reply = accepted ? {ok:true} : {ok:false,error:'invalid_target'};
        retired.resolve(reply);
        await late(reply);
        assert.equal(queue.hasPending,!accepted);
        current.resolve({ok:true});
        assert.equal(await command.finished,true);
        assert.equal(command.receipt().protocolCheck.replays,1);
    }
});

test('revocation during a snapshot read cancels the old queue before a new round can send',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {client,pair,writes,queue,start,revoke} = seat();
    const snapshot = Promise.withResolvers();
    client.refreshPair = () => snapshot.promise;
    const command = start();
    await flush();
    t.mock.timers.tick(1000);
    await flush();
    revoke();
    snapshot.resolve(pair);
    assert.equal(await command.finished,false);
    assert.equal(writes.length,1);
    assert.equal(queue.communicationIssue,'cancelled');
});

test('a replaced feed cannot authorize a replay from an older snapshot read',async () => {
    const {client,pair,queue,start,writes} = seat(1);
    const read = Promise.withResolvers();
    client.refreshPair = () => read.promise;
    const command = start();
    await flush();
    client.feed = {pair:structuredClone(pair)};
    read.resolve(pair);
    assert.equal(await command.finished,false);
    assert.deepEqual([queue.hasPending,command.receipt().code,writes.length],[false,'verification_closed',1]);
});

test('a newer watermark can veto an older probe before a human or hosted replay',async () => {
    for (const hosted of [false,true]) for (const last of ['8','6']) {
        const {client,pair,writes} = seat(1);
        const updates = [];
        const queue = new ActionQueue(client,(_key,state,code) => updates.push([state,code]),undefined,hosted,() => true);
        const read = Promise.withResolvers();
        client.refreshPair = () => read.promise;
        const finished = hosted ? queue.submitTracked(ballot,{target:2},step).finished : queue.submit(ballot,{target:2});
        await flush();
        read.resolve(pair);
        const live = client.feed.pair = structuredClone(pair);
        live.room.version = '5';
        live.self.current_game.last_sequence = last;
        assert.equal(await finished,false);
        assert.deepEqual(writes.map(write => write.sequence),['8']);
        assert.deepEqual(updates.at(-1),['unknown','unconfirmed']);
        assert.equal(queue.hasPending,true);
    }
});

test('a matched vote on the newer paired board settles a lost reply before checking permissions',async () => {
    for (const hosted of [false,true]) for (const newer of ['push','probe']) {
        const {client,pair,writes} = seat(1);
        const updates = [], read = Promise.withResolvers();
        client.request = async (_,{data}) => { writes.push(data); throw new GameError('timeout'); };
        client.refreshPair = () => read.promise;
        const queue = new ActionQueue(client,(_key,state,code) => updates.push([state,code]),undefined,hosted,() => true);
        const finished = hosted ? queue.submitTracked(ballot,{target:2},step).finished : queue.submit(ballot,{target:2});
        await flush();
        const confirmed = structuredClone(pair);
        confirmed.room.version = '5';
        confirmed.self.current_game = {last_sequence:'8',submitted:[{action:'vote',target:2}]};
        confirmed.self.actions = [];
        read.resolve(newer === 'probe' ? confirmed : pair);
        if (newer === 'push') client.feed.pair = confirmed;
        const accepted = await finished;
        assert.deepEqual(updates.at(-1),['accepted',undefined]);
        assert.ok(accepted);
        assert.equal(queue.hasPending,false);
        assert.deepEqual(writes.map(write => write.sequence),['8']);
        if (hosted) assert.deepEqual(queue.receiptFor(step).protocolCheck,{window:'3',version:'5',lastSequence:'8',replays:0});
    }
});

test('a duplicate probes immediately and cannot restart a hosted retry round',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    for (const accepted of [true,false]) {
        const {client,pair,queue,start,writes,checks} = seat();
        client.request = async (_,{data}) => {
            writes.push(data);
            if (accepted) pair.self.current_game = {last_sequence:data.sequence,submitted:[{action:'vote',target:2}]};
            throw new GameError('duplicate_action');
        };
        const command = start();
        await flush();
        const {state,code,protocolCheck} = command.receipt();
        assert.deepEqual([state,code],accepted ? ['accepted',undefined] : ['failed','duplicate_action']);
        assert.equal(await command.finished,accepted);
        t.mock.timers.tick(8000);
        await flush();
        assert.deepEqual([writes.length,checks,protocolCheck.replays,queue.hasPending],[1,[1],0,false]);
    }
});

test('a duplicate remains read-only across an incomplete probe or a reconnect',async () => {
    for (const reconnect of [false,true]) for (const accepted of [false,true]) {
        const {client,pair,queue,writes,start} = seat();
        client.endpoint = 'ws://local';
        client.credentials = {user_id:'8',recordingKey:'duplicate-'+reconnect+'-'+accepted};
        client.request = async (_,{data}) => { writes.push(data); throw new GameError('duplicate_action'); };
        client.refreshPair = async () => {
            if (reconnect) return new Promise(()=>{});
            pair.self.current_game.last_sequence = undefined;
            return pair;
        };
        const command = start();
        await flush();
        assert.equal(queue.hasPending,true);
        if (reconnect) queue.suspend();
        await command.finished;
        client.refreshPair = async () => pair;
        pair.room.version = '5';
        pair.self.current_game = accepted ? {last_sequence:'8',submitted:[{action:'vote',target:2}]} : {last_sequence:'7',submitted:[]};
        const active = reconnect ? new ActionQueue(client,()=>{},undefined,true,()=>true,queue) : queue;
        if (reconnect) active.restore(pair,true,()=>true);
        else active.reconcileObserved(pair);
        await flush();
        assert.equal(writes.length,1);
        const receipt = active.receiptFor(step);
        assert.deepEqual([receipt.state,receipt.code],accepted ? ['accepted',undefined] : ['failed','duplicate_action']);
        assert.equal(active.hasPending,false);
    }
});

test('a hung verification cannot cross the deadline or turn a lost acknowledgement into a definite rejection',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    for (const code of ['busy','timeout']) {
        const {client,pair,queue,writes,start} = seat(2);
        const read = Promise.withResolvers();
        client.feed.deadline = performance.now()+5000;
        client.refreshPair = () => read.promise;
        client.request = async (_,{data}) => { writes.push(data); throw new GameError(code); };
        const command = start();
        await flush();
        client.feed.deadline = 0;
        t.mock.timers.tick(5000);
        assert.equal(await command.finished,false);
        const receipt = command.receipt();
        assert.deepEqual([receipt.state,receipt.code],code === 'busy' ? ['failed','deadline_passed'] : ['unknown','verification_closed']);
        assert.equal(receipt.transportIssue,code);
        assert.equal(queue.hasPending,false);
        read.resolve(pair);
        await flush();
        assert.equal(writes.length,1);
    }
});

test('a suspended write survives reconnect and unavailable storage only for its original identity and matching batch',async t => {
    const descriptor = Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,get() { throw new Error('storage disabled'); }});
    t.after(() => {
        if (descriptor) Object.defineProperty(globalThis,'sessionStorage',descriptor);
        else delete globalThis.sessionStorage;
    });
    for (const outcome of ['replay','consumed','expired','stream','user','batch']) {
        const {client,pair,queue,start,writes} = seat();
        client.endpoint = 'ws://local';
        client.credentials = {user_id:'8',recordingKey:'original'};
        const first = Promise.withResolvers();
        client.request = (_,{data}) => { writes.push(data); return first.promise; };
        const command = start();
        await flush();
        queue.suspend();
        assert.equal(await command.finished,false);
        const reconnect = previous => new ActionQueue(client,() => {},undefined,true,() => true,previous);
        const failedLogin = reconnect(queue);
        failedLogin.suspend('timeout');
        const restored = reconnect(failedLogin);
        if (outcome === 'consumed') pair.self.current_game.last_sequence = '8';
        if (outcome === 'expired') pair.room.window_id = '4';
        if (outcome === 'stream') pair.self.private_stream_id = '6';
        if (outcome === 'user') client.credentials.recordingKey = 'new';
        client.request = async (_,{data}) => { writes.push(data); return {ok:true}; };
        restored.restore(pair,true,write => outcome !== 'batch' && write.step.batchId === step.batchId);
        first.resolve({ok:true});
        await flush();
        assert.equal(writes.length,outcome === 'replay' ? 2 : 1,outcome);
        if (outcome === 'user' || outcome === 'stream') {
            assert.equal(restored.receiptFor(step),undefined);
            continue;
        }
        if (outcome === 'consumed') {
            assert.equal(restored.hasPending,true);
            assert.equal(restored.receiptFor(step).state,'unknown');
            restored.dismiss();
        }
        const write = restored.takeRestoredWrite(pair);
        assert.equal(restored.takeRestoredWrite(pair),undefined);
        assert.deepEqual([write.id,write.step,write.transportIssue],[command.receipt().id,step,'disconnected']);
        if (outcome === 'replay') {
            assert.equal(write.state,'accepted');
            assert.equal(write.protocolCheck.replays,1);
            assert.deepEqual(writes[0],writes[1]);
        } else if (outcome === 'expired') assert.equal(write.code,'stale_window');
        else assert.equal(write.state,'unknown');
    }
});

test('a shortened deadline cancels backoff before another probe and frees the next window',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const {client,pair,queue,start,writes,checks} = seat();
    client.feed.deadline = performance.now()+60000;
    const command = start();
    await flush();
    client.feed.deadline = 0;
    queue.releaseExpired(pair);
    await flush();
    assert.equal(queue.hasPending,false);
    assert.equal(command.receipt().code,'deadline_passed');
    pair.room.window_id = '4';
    client.feed.deadline = performance.now()+60000;
    client.request = async (_,{data}) => { writes.push(data); return {ok:true}; };
    assert.ok(await queue.submitTracked(ballot,{target:1},{...step,index:3}).finished);
    t.mock.timers.tick(60000);
    await flush();
    assert.deepEqual(checks,[]);
    assert.deepEqual(writes.map(w => [w.window_id,w.sequence]),[['3','8'],['4','9']]);
});

test('hosted delivery checks the final paired board before retiring an unconfirmed command',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const {client,pair,queue,start,writes}=seat(1);
    client.feed.deadline=performance.now()+60000;
    client.refreshPair=async()=>{
        pair.self.current_game.last_sequence='8';
        return pair;
    };
    const command=start();
    assert.equal(await command.finished,false);
    assert.equal(queue.pendingState,'unknown');
    pair.room.version='5';
    pair.self.current_game.submitted=[{action:'vote',target:2}];
    client.feed.deadline=0;
    queue.releaseExpired(pair);
    assert.equal(queue.hasPending,false);
    assert.equal(command.receipt().state,'accepted');
    assert.equal(command.receipt().protocolCheck.version,'5');
    assert.equal(writes.length,1);
});

test('a later paired window settles a failed verification using its own sequence evidence',async () => {
    for (const consumed of [false,true]) {
        const {client,pair,queue,start,writes} = seat(1);
        client.refreshPair = async () => { throw new GameError('not_member'); };
        const command = start();
        assert.equal(await command.finished,false);
        assert.equal(queue.hasPending,true);
        pair.room.window_id = '4';
        if (consumed) pair.self.current_game.last_sequence = '8';
        queue.releaseExpired(pair);
        const {state,code,protocolCheck} = command.receipt();
        assert.deepEqual([state,code],consumed ? ['unknown','verification_closed'] : ['failed','stale_window']);
        assert.equal(protocolCheck.window,'4');
        assert.equal(queue.hasPending,false);
        assert.equal(writes.length,1);
    }
});

test('a restored chat receipt reserves its own echo before the next identical message',async () => {
    const {client,pair,queue,writes} = seat();
    const action = {action:'game_chat',channel:'game'}, args = {text:'hello'};
    client.endpoint = 'ws://local';
    client.credentials = {user_id:'8',recordingKey:'repeated-chat'};
    pair.room.public_seq = '10';
    pair.self.chat = {game:'write'};
    pair.self.actions = [action];
    client.request = async (_,{data}) => { writes.push(data); return {ok:true}; };
    assert.equal(await queue.submitTracked(action,args,step).finished,true);
    queue.suspend();

    const rows = [], wire = Promise.withResolvers();
    client.request = (_,{data}) => { writes.push(data); return wire.promise; };
    const restored = new ActionQueue(client,()=>{},()=>rows,true,()=>true,queue);
    restored.restore(pair,true,()=>true);
    assert.equal(restored.takeRestoredWrite(pair).state,'accepted');
    const next = restored.submitTracked(action,args,{...step,index:3});
    await flush();
    assert.deepEqual(writes.map(m=>m.sequence),['8','9']);
    const echo = seq => ({stream:'public',event:{event:'chat',sender:'8',window_id:'3',channel:'game',seq,...args}});
    rows.push(echo('11'));
    restored.reconcileObserved(pair);
    assert.equal(restored.hasPending,true);
    rows.push(echo('12'));
    restored.reconcileObserved(pair);
    assert.equal(restored.hasPending,false);
    assert.equal(await next.finished,true);
    wire.resolve({ok:true});
});

test('restoring a consumed chat from an earlier window never starts another network replay',async () => {
    for (const echo of [false,true]) {
        const {client,pair,queue,writes} = seat();
        const chat = {action:'game_chat',channel:'game'}, line = 'hello';
        client.endpoint = 'ws://local';
        client.credentials = {user_id:'8',recordingKey:'chat-'+echo};
        pair.room.public_seq = '10';
        pair.self.chat = {game:'write'};
        pair.self.actions = [chat];
        const pending = Promise.withResolvers();
        client.request = (_,{data}) => { writes.push(data); return pending.promise; };
        const command = queue.submitTracked(chat,{text:line},step);
        await flush();
        queue.suspend();
        await command.finished;
        pair.room.window_id = '4';
        pair.self.current_game.last_sequence = '8';
        pair.self.actions = [ballot];
        let repairs = 0;
        client.recover = () => { ++repairs; return pending.promise; };
        const rows = echo ? [{stream:'public',event:{event:'chat',seq:'11',sender:'8',window_id:'3',channel:'game',text:line}}] : [];
        const restored = new ActionQueue(client,() => {},() => rows,true,() => true,queue);
        restored.restore(pair,true,() => true);
        await flush();
        assert.equal(repairs,0);
        assert.equal(restored.hasPending,false);
        assert.equal(restored.takeRestoredWrite(pair).state,echo ? 'accepted' : 'unknown');
        assert.equal(writes.length,1);
        pending.resolve({ok:true});
    }
});

test('a failed snapshot read leaves a consumed speech unconfirmed throughout the echo grace period',async t => {
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    t.mock.method(performance,'now',() => Date.now());
    for (const echo of [true,false]) {
        const {client,pair,writes,checks} = seat(1);
        const rows = [], states = [], chat = {action:'game_chat',channel:'game'}, end = {action:'end_speech'};
        pair.room.public_seq = '10';
        pair.self.chat = {game:'write'};
        pair.self.actions = [chat,end];
        client.settings.timeout = 6000;
        client.feed.deadline = performance.now()+20000;
        client.request = async (_,{data}) => { writes.push(data); throw new GameError('timeout'); };
        client.refreshPair = async () => { checks.push('probe'); throw new GameError('invalid_reply'); };
        const queue = new ActionQueue(client,(_,state) => states.push(state),() => rows,true,() => true);
        const command = queue.submitTracked(chat,{text:'hello'},step,true);
        await flush();
        assert.equal(queue.communicationIssue,'invalid_reply');
        pair.self.current_game.last_sequence = '8';
        queue.reconcileObserved(pair);
        await flush();
        assert.equal(states.at(-1),'unknown');
        assert.equal(queue.pendingState,'unknown');
        assert.equal(await command.finished,false);
        assert.equal(queue.submitTracked(end,{}, {...step,index:3}),undefined);
        t.mock.timers.tick(5999);
        await flush();
        assert.equal(queue.hasPending,true);
        if (echo) {
            rows.push({stream:'public',event:{event:'chat',window_id:'3',seq:'11',sender:'8',channel:'game',text:'hello'}});
            queue.reconcileObserved(pair);
        }
        t.mock.timers.tick(1);
        await flush();
        assert.equal(queue.hasPending,false);
        assert.equal(command.receipt().state,echo ? 'accepted' : 'unknown');
        assert.equal(command.receipt().protocolCheck.lastSequence,'8');
        assert.deepEqual([writes.length,checks.length],[1,1]);
    }
});

test('on the same connection a consumed chat waits for the in-flight history before closing',async () => {
    for (const path of ['live','probe','missing','ended']) {
        const {client,pair,writes} = seat(1);
        const rows = [], chat = {action:'game_chat',channel:'game'};
        const queue = new ActionQueue(client,() => {},() => rows,true,() => true);
        pair.room.public_seq = '10';
        pair.self.chat = {game:'write'};
        pair.self.actions = [chat];
        const receipt = Promise.withResolvers(), read = Promise.withResolvers();
        client.request = (_,{data}) => { writes.push(data); return receipt.promise; };
        client.refreshPair = () => read.promise;
        const command = queue.submitTracked(chat,{text:'hello'},step);
        await flush();
        if (path === 'probe') {
            receipt.reject(new GameError('timeout'));
            await flush();
        }
        const next = client.feed.pair = structuredClone(pair);
        next.room.window_id = '4';
        next.self.current_game.last_sequence = '8';
        if (path === 'ended') {
            next.room.running = false;
            next.self.last_result = next.self.current_game;
            next.self.current_game = null;
        }
        if (path === 'probe') {
            client.historyPending = true;
            read.resolve(next);
        } else queue.releaseExpired(next,true);
        await flush();
        assert.equal(queue.hasPending,true,path);
        if (path !== 'missing') rows.push({stream:'public',event:{event:'chat',seq:'11',sender:'8',
            window_id:'3',channel:'game',text:'hello'}});
        client.historyPending = false;
        queue.releaseExpired(next,false);
        await command.finished;
        assert.equal(queue.hasPending,false,path);
        assert.equal(command.receipt().state,path === 'missing' ? 'unknown' : 'accepted',path);
        assert.equal(writes.length,1);
        receipt.resolve({ok:true});
    }
});

async function socketSeat(t,send) {
    const original = globalThis.WebSocket;
    globalThis.WebSocket = class {
        send(payload) { send(JSON.parse(payload)); }
        close() {}
    };
    t.after(() => { globalThis.WebSocket = original; });
    const fixture = seat();
    const {client} = fixture;
    const ended = [];
    const connection = client.connection = new Connection('ws://local',{timeout:1000,retries:0},() => {},e => ended.push(e.code));
    t.after(() => connection.close());
    const emit = data => connection.socket.onmessage({data:JSON.stringify(data)});
    emit({event:'hello',connection_id:'1',max_message_bytes:8192,max_chat_bytes:2048,max_chat_codepoints:500});
    await connection.hello;
    client.request = (...args) => connection.send(...args);
    return {...fixture,emit,ended};
}

for (const code of ['cancelled','replaced']) test('hosted delivery keeps a live socket usable after an explicit '+code+' rejection',async t => {
    const sent=[];
    const {queue,start,emit,ended,pair}=await socketSeat(t,m=>sent.push(m));
    const first=start();
    await flush();
    emit({ok:false,error:code,request_id:sent[0].request_id});
    assert.equal(await first.finished,false);
    assert.deepEqual([first.receipt().state,first.receipt().code],['failed',code]);
    assert.equal(queue.communicationIssue,undefined);
    assert.equal(queue.hasPending,false);
    pair.room.window_id='4';
    queue.releaseExpired(pair);
    const next=queue.submitTracked(ballot,{target:1},{batchId:'next',index:0});
    await flush();
    assert.deepEqual(sent.map(m=>m.data.sequence),['8','9']);
    emit({ok:true,request_id:sent[1].request_id});
    assert.equal(await next.finished,true);
    assert.deepEqual(ended,[]);
});

test('hosted delivery retires a sequence-less wire record without guessing a first send',async t=>{
    const {client,pair,writes}=seat();
    client.endpoint='ws://local';
    client.credentials={user_id:'8',recordingKey:'incomplete'};
    const key=JSON.stringify(['lycan:pending',client.endpoint,'incomplete','8']);
    const intent={id:'old',key:'vote',room:'1',game:'2',window:'3',stream:'5',running:true,
        action:ballot,args:{target:2},before:null,attempts:0,step};
    const saved=new Map([[key,JSON.stringify(intent)]]);
    const previous=Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:{
        getItem:key=>saved.get(key)??null,setItem:(key,value)=>saved.set(key,value),removeItem:key=>saved.delete(key),
    }});
    t.after(()=>previous?Object.defineProperty(globalThis,'sessionStorage',previous):delete globalThis.sessionStorage);
    const queue=new ActionQueue(client,()=>{},undefined,true,()=>true);
    queue.restore(pair,true,()=>true);
    await flush();
    assert.deepEqual(writes,[]);
    pair.room.window_id='4';
    queue.releaseExpired(pair);
    assert.equal(queue.hasPending,false);
    const write=queue.takeRestoredWrite(pair);
    assert.deepEqual([write.state,write.code,write.sequence],['unknown','verification_closed',undefined]);
    client.request=async (_,{data})=>{writes.push(data);return {ok:true};};
    assert.ok(await queue.submitTracked(ballot,{target:1},{batchId:'next',index:0}).finished);
    assert.deepEqual(writes.map(data=>data.window_id),['4']);
});

test('a synchronous socket send failure enters session recovery even before a close event',async t => {
    const {queue,start,ended} = await socketSeat(t,() => { throw new Error('failed send'); });
    const command = start();
    assert.equal(await command.finished,false);
    assert.deepEqual(ended,['disconnected']);
    assert.equal(queue.hasPending,true);
    assert.equal(command.receipt().transportIssue,'disconnected');
});

for (const first of ['busy','timeout','accepted','invalid_reply']) test('a duplicate waits for the original late '+first+' reply',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const sent = [];
    const {client,queue,start,emit} = await socketSeat(t,m => sent.push(m));
    client.settings.retries = 1;
    const command = start();
    await flush();
    t.mock.timers.tick(1000);
    await flush();
    assert.deepEqual(sent.map(m=>m.data.sequence),['8','8']);
    emit({ok:false,error:'duplicate_action',request_id:sent[1].request_id});
    await flush();
    assert.equal(queue.hasPending,true);
    emit({ok:first==='accepted',error:first==='accepted' ? undefined : first,request_id:sent[0].request_id});
    await flush();
    const expected = first==='accepted' ? ['accepted',undefined] : first==='invalid_reply'
        ? ['unknown','unconfirmed'] : ['failed','duplicate_action'];
    assert.equal(queue.hasPending,first==='invalid_reply');
    assert.deepEqual([command.receipt().state,command.receipt().code],expected);
    assert.equal(sent.length,2);
});

for (const late of [false,true]) test('a '+(late?'late ':'')+'server timeout explicitly rejects its send at the deadline',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const sent = [];
    const {client,pair,queue,start,emit} = await socketSeat(t,m => sent.push(m));
    client.feed.deadline = performance.now()+60000;
    const command = start();
    await flush();
    if (late) {
        t.mock.timers.tick(1000);
        await flush();
    }
    emit({ok:false,error:'timeout',request_id:sent[0].request_id});
    await flush();
    assert.equal(queue.hasPending,true);
    client.feed.deadline = 0;
    queue.releaseExpired(pair);
    assert.equal(await command.finished,false);
    assert.deepEqual([command.receipt().state,command.receipt().code],['failed','deadline_passed']);
    assert.equal(sent.length,1);
});

test('a malformed acknowledgement before a busy retry cannot prove rejection at the deadline',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const sent = [];
    const {client,pair,queue,start,emit} = await socketSeat(t,m => sent.push(m));
    client.feed.deadline = performance.now()+60000;
    client.settings.retries = 1;
    const command = start();
    await flush();
    emit({ok:false,request_id:sent[0].request_id});
    await flush();
    assert.deepEqual(sent.map(m=>m.data.sequence),['8','8']);
    emit({ok:false,error:'busy',request_id:sent[1].request_id});
    await flush();
    client.feed.deadline = 0;
    queue.releaseExpired(pair);
    assert.equal(await command.finished,false);
    assert.deepEqual([command.receipt().state,command.receipt().code],['unknown','verification_closed']);
    assert.equal(queue.hasPending,false);
});

for (const code of ['busy','timeout']) test('a '+code+' response cannot overrule a consumed sequence awaiting confirmation',async t => {
    const sent = [];
    const {client,pair,queue,start,emit} = await socketSeat(t,m => sent.push(m));
    client.settings.retries = 1;
    const command = start();
    await flush();
    pair.self.current_game.last_sequence = sent[0].data.sequence;
    emit({ok:false,error:code,request_id:sent[0].request_id});
    assert.equal(await command.finished,false);
    assert.equal(command.receipt().state,'unknown');
    assert.equal(await command.receipt().lateReceipt,undefined);
    pair.self.current_game.submitted.push({action:'vote',target:2});
    queue.reconcileObserved(pair);
    assert.equal(command.receipt().state,'accepted');
    assert.equal(queue.hasPending,false);
    assert.equal(sent.length,1);
});

for (const late of [false,true]) test('a malformed '+(late ? 'late ' : '')+'reply cannot disprove a consumed sequence',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const sent = [];
    const {pair,queue,start,emit} = await socketSeat(t,m => sent.push(m));
    const command = start();
    await flush();
    if (late) {
        t.mock.timers.tick(1000);
        await flush();
    }
    pair.self.current_game.last_sequence = sent[0].data.sequence;
    emit({ok:false,request_id:sent[0].request_id});
    await flush();
    pair.room.window_id = '4';
    queue.releaseExpired(pair);
    assert.equal(await command.finished,false);
    assert.equal(command.receipt().state,'unknown');
    assert.equal(await command.receipt().lateReceipt,undefined);
    assert.equal(queue.hasPending,false);
    assert.equal(sent.length,1);
});

for (const accepted of [false,true]) test('a late duplicate waits for the probe without replaying an '+(accepted?'accepted':'unused')+' sequence',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const sent = [], read = Promise.withResolvers();
    const {client,pair,queue,start,emit} = await socketSeat(t,m => sent.push(m));
    client.refreshPair = () => read.promise;
    const command = start();
    await flush();
    t.mock.timers.tick(1000);
    await flush();
    emit({ok:false,error:'duplicate_action',request_id:sent[0].request_id});
    await flush();
    assert.equal(queue.hasPending,true);
    t.mock.timers.tick(1000);
    if (accepted) pair.self.current_game = {last_sequence:'8',submitted:[{action:'vote',target:2}]};
    read.resolve(pair);
    await flush();
    assert.equal(sent.length,1);
    assert.equal(await command.finished,accepted);
    const {state,code} = command.receipt();
    assert.deepEqual([state,code],accepted ? ['accepted',undefined] : ['failed','duplicate_action']);
});

for (const phase of ['backoff','probe','deadline']) test('late busy during '+phase+' does not fail a hosted command',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const sent = [], read = Promise.withResolvers();
    const {client,pair,queue,start,emit} = await socketSeat(t,m => sent.push(m));
    client.feed.deadline = performance.now()+60000;
    client.refreshPair = () => read.promise;
    const command = start();
    await flush();
    t.mock.timers.tick(1000);
    await flush();
    if (phase === 'probe') {
        t.mock.timers.tick(1000);
        await flush();
    }
    emit({ok:false,error:'busy',request_id:sent[0].request_id});
    await flush();
    assert.equal(queue.hasPending,true);
    assert.equal(sent.length,1);
    if (phase === 'deadline') {
        client.feed.deadline = 0;
        queue.releaseExpired(pair);
        assert.equal(await command.finished,false);
        assert.equal(command.receipt().code,'deadline_passed');
        assert.equal(command.receipt().lateReceipt,undefined);
        return;
    }
    if (phase === 'backoff') t.mock.timers.tick(1000);
    read.resolve(pair);
    await flush();
    assert.deepEqual(sent[1].data,sent[0].data);
    emit({ok:true,request_id:sent[1].request_id});
    assert.ok(await command.finished);
    assert.equal(sent.length,2);
});

test('a settled game needs actual last_result evidence before declaring the step unused',async () => {
    for (const last of [null,'0',undefined]) {
        const {client,pair,queue,start,writes} = seat();
        client.endpoint = 'ws://local';
        client.credentials = {user_id:'8',recordingKey:'ended-'+last};
        pair.self.current_game.last_sequence = null;
        const command = start();
        await flush();
        queue.suspend();
        await command.finished;
        pair.room.running = false;
        delete pair.room.window_id;
        pair.self.current_game = null;
        pair.self.last_result = last === undefined ? null : {last_sequence:last,submitted:[]};
        const restored = new ActionQueue(client,() => {},undefined,true,() => true,queue);
        restored.restore(pair,false,() => true);
        await flush();
        const {state,code} = restored.receiptFor(step);
        assert.deepEqual([state,code],last === null ? ['failed','stale_window'] : ['unknown','verification_closed']);
        assert.equal(restored.hasPending,false);
        assert.equal(writes.length,1);
    }
});

test('a human queue retains its configured retry limit with no hosted backoff',async t => {
    t.mock.timers.enable({apis:['setTimeout']});
    for (const retries of [0,2]) {
        const {client,writes} = seat(retries);
        const updates = [];
        const queue = new ActionQueue(client,(_key,state,code) => updates.push([state,code]),undefined,false,() => true);
        assert.equal(await queue.submit(ballot,{target:1}),false);
        assert.deepEqual(updates.at(-1),['failed','retry_exhausted']);
        t.mock.timers.tick(8000);
        await flush();
        assert.equal(writes.length,1+retries);
        assert.equal(queue.hasPending,false);
    }
});

test('a seat stops scheduling after seven reconnects or sixty seconds and resets on success',t => {
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    t.mock.method(Math,'random',() => 0);
    const reconnect = new Reconnect();
    let retries = 0, stopped = 0;
    const schedule = () => reconnect.schedule(() => { ++retries; },() => { ++stopped; });
    for (const [index,delay] of [1000,2000,4000,8000,8000,8000,8000].entries()) {
        assert.equal(schedule(),index+1);
        t.mock.timers.tick(delay);
        assert.equal(retries,index+1);
    }
    assert.equal(schedule(),undefined);
    assert.equal(stopped,1);
    reconnect.reset();
    assert.equal(schedule(),1);
    t.mock.timers.tick(60000);
    assert.deepEqual([retries,stopped],[7,2]);
});

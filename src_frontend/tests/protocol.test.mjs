import { advanceCursor, mergeHistory } from '../src/session/history.ts';
import { loginIdentity } from '../src/session/login.ts';
import assert from 'node:assert/strict';
import test from 'node:test';
import { requestSettings } from '../request-settings.mjs';
import { Connection } from '../src/protocol/connection.ts';
import { GameClient } from '../src/protocol/client.ts';
import { saveIdentity, serverAddress, storedIdentity } from '../src/protocol/servers.ts';
import { RoomFeed } from '../src/protocol/feed.ts';
import { compareSeq, isId, readTemplateCatalog } from '../src/protocol/messages.ts';
import { presetName, roleName } from '../src/ui/game-labels.ts';
import './protocol-retry.mjs';

test('catalog keeps server keys in order and resolves all labels locally', () => {
    const keys = {roles:['witch', 'future_role'], presets:['six_player_open', 'future_preset']};
    assert.deepEqual(readTemplateCatalog(keys), keys);
    const legacy = list => list.map(key => ({key, name:'old label'}));
    const catalog = readTemplateCatalog({roles:legacy(keys.roles), presets:legacy(keys.presets)});
    assert.deepEqual(catalog, keys);
    assert.deepEqual(catalog.roles.map(roleName), ['女巫', 'future_role']);
    assert.deepEqual(catalog.presets.map(presetName), ['六人明牌场', 'future_preset']);
    assert.equal(presetName(null), '自定义板');
    for (const roles of [undefined, [], [''], ['witch','witch'], [{name:'witch'}], [123]])
        assert.equal(readTemplateCatalog({...keys, roles}), undefined);
});

test('server selection accepts canonical IPv4, IPv6 and DNS endpoints', () => {
    assert.equal(serverAddress('::1','28471',false),'ws://[::1]:28471/ws/game');
    assert.equal(serverAddress('GAME.example','443',true),'wss://game.example/ws/game');
    assert.equal(serverAddress('127.0.0.1','80',false),'ws://127.0.0.1/ws/game');
    for (const host of ['999.0.0.1','127.1','[::1]:42','a@other','example/a','127.0.00.1']) assert.throws(() => serverAddress(host,'443',true));
    for (const port of ['','0','65536','2e2']) assert.throws(() => serverAddress('localhost',port,false));
});

test('hosted profiles keep their own credentials when a restarted server reuses a user ID', t => {
    const entries = new Map();
    const original = Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    const storage = {
        get length() { return entries.size; },
        key: i => [...entries.keys()][i] ?? null,
        getItem: key => entries.get(key) ?? null,
        setItem: (key, value) => entries.set(key, value),
        removeItem: key => entries.delete(key),
    };
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:storage});
    t.after(() => {
        if (original) Object.defineProperty(globalThis,'sessionStorage',original);
        else delete globalThis.sessionStorage;
    });
    const endpoint = 'ws://local/ws/game';
    const old = {user_id:'1', token:'a'.repeat(64), recordingKey:'first'};
    const next = {...old, token:'b'.repeat(64), recordingKey:'second'};
    // A unique pointer written by the previous release still recovers its original recording.
    const pointer = profile => JSON.stringify(['lycan:bot',endpoint,profile]);
    const legacy = JSON.stringify(['lycan:bot-session',endpoint,old.user_id]);
    sessionStorage.setItem(pointer('A'),old.user_id);
    sessionStorage.setItem(legacy,JSON.stringify(old));
    saveIdentity(endpoint,next,'B');
    assert.deepEqual(storedIdentity(endpoint,'A'),old);
    assert.deepEqual(storedIdentity(endpoint,'B'),next);
    saveIdentity(endpoint,null,'A');
    assert.deepEqual(storedIdentity(endpoint,'B'),next);

    // An already ambiguous legacy record cannot authenticate either profile.
    sessionStorage.setItem(pointer('X'),old.user_id);
    sessionStorage.setItem(pointer('Y'),old.user_id);
    sessionStorage.setItem(legacy,JSON.stringify(old));
    assert.equal(storedIdentity(endpoint,'X'),null);
    saveIdentity(endpoint,null,'X');
    assert.equal(storedIdentity(endpoint,'Y'),null);
    assert.deepEqual(storedIdentity(endpoint,'B'),next);
});

test('failed session writes shadow stale credentials independently per endpoint and profile', t => {
    const entries = new Map();
    const original = Object.getOwnPropertyDescriptor(globalThis,'sessionStorage');
    let blocked = false;
    const storage = {
        getItem: key => entries.get(key) ?? null,
        setItem(key,value) { if (blocked) throw new Error('quota'); entries.set(key,value); },
        removeItem(key) { if (blocked) throw new Error('blocked'); entries.delete(key); },
    };
    Object.defineProperty(globalThis,'sessionStorage',{configurable:true,value:storage});
    t.after(() => {
        if (original) Object.defineProperty(globalThis,'sessionStorage',original);
        else delete globalThis.sessionStorage;
    });
    const endpoint = 'ws://quota/ws/game';
    const old = {user_id:'0',token:'a'.repeat(64),recordingKey:'old'};
    const next = {...old,token:'b'.repeat(64),recordingKey:'new'};
    for (const profile of [undefined,'A','B']) saveIdentity(endpoint,old,profile);
    blocked = true;
    const login = loginIdentity(endpoint,'A','New');
    login.save(next);
    login.pause();
    assert.ok(login.canRetry());
    assert.deepEqual(loginIdentity(endpoint,'A').login,next);
    assert.equal(storedIdentity('ws://other/ws/game','A'),null);
    assert.deepEqual(storedIdentity(endpoint,'B'),old);
    assert.deepEqual(storedIdentity(endpoint),old);
    login.save(null);
    assert.equal(login.canRetry(),false);
    assert.equal(storedIdentity(endpoint,'A'),null);
    blocked = false;
    saveIdentity(endpoint,next,'A');
    entries.clear();
    assert.equal(storedIdentity(endpoint,'A'),null);
});

test('pending room confirmations require the same game, private stream and paired permissions',()=>{
    const feed=new RoomFeed('1','2');
    const target={user_id:'3',seat:null};
    const ops=[{op:'close_room'},{op:'kick_member',target_ids:['3']}];
    let version=0;
    function publish({game_id='7',running=false,stream='4',permissions=ops}={}) {
        const stamp={room_id:'1',game_id,version:String(++version),public_seq:'0',remaining_ms:null};
        feed.snapshot({...stamp,event:'room_snapshot',running,configuration:{},members:[target]});
        if (version>1) assert.equal(feed.permitsRoomOperation(before,'close_room'),false);
        return feed.snapshot({...stamp,event:'private_snapshot',user_id:'2',private_stream_id:stream,
            private_seq:'0',actions:[],chat:{},room_operations:permissions});
    }
    const before=publish();
    publish();
    assert.ok(feed.permitsRoomOperation(before,'close_room'));
    assert.ok(feed.permitsRoomOperation(before,'kick_member',target));
    publish({permissions:[{op:'kick_member',target_ids:['5']}]});
    assert.equal(feed.permitsRoomOperation(before,'kick_member',target),false);
    assert.equal(feed.permitsRoomOperation(before,'close_room'),false);
    for (const update of [{game_id:'8'},{running:true},{stream:'6'}]) {
        publish(update);
        assert.equal(feed.permitsRoomOperation(before,'close_room'),false);
    }
});

for (const kind of ['room_snapshot','event_batch','sync_batch']) test('a paginated '+kind+' fences idle room actions from its first page until a fresh pair arrives',()=>{
    const feed=new RoomFeed('1','2');
    const target={user_id:'3',seat:null};
    const stamp={room_id:'1',game_id:null,version:'1',public_seq:'0',remaining_ms:null};
    const room={...stamp,event:'room_snapshot',running:false,configuration:{},members:[target]};
    const hand={...stamp,event:'private_snapshot',user_id:'2',private_stream_id:'4',private_seq:'0',
        actions:[],chat:{},room_operations:[{op:'leave_room'},{op:'kick_member',target_ids:['3']}]};
    feed.snapshot(room);
    const before=feed.snapshot(hand);
    assert.ok(feed.permitsRoomOperation(before,'leave_room'));
    const first={event:'page',kind,room_id:'1',game_id:'5',version:'2',index:0,last:false,fragment:'{'};
    if(kind!=='room_snapshot') {
        feed.unpack({...first,stream:'private',private_stream_id:'9'});
        assert.ok(feed.permitsRoomOperation(before,'leave_room'));
        first.stream='public';
    }
    assert.equal(feed.unpack(first),null);
    assert.equal(feed.permitsRoomOperation(before,'leave_room'),false);
    assert.equal(feed.permitsRoomOperation(before,'kick_member',target),false);
    assert.throws(()=>feed.unpack({...first,index:2}),/incomplete_feed/);
    assert.equal(feed.permitsRoomOperation(before,'leave_room'),false);
    feed.snapshot({...room,version:'3',game_id:'5',running:true});
    const playing=feed.snapshot({...hand,version:'3',game_id:'5'});
    assert.equal(feed.permitsRoomOperation(before,'leave_room'),false);
    assert.ok(feed.permitsRoomOperation(playing,'leave_room'));
});

test('paired and paginated feed preserves private scope, water and UTF-8', () => {
    assert.ok(isId('18446744073709551615'));
    assert.deepEqual(['0','1','18446744073709551615'].sort(compareSeq),['18446744073709551615','0','1']);
    for (const invalid of ['01', '18446744073709551616', 0, null]) assert.equal(isId(invalid), false);
    const feed = new RoomFeed('0', '1');
    const stamp = {room_id: '0', game_id: '0', window_id:'1', version: '18446744073709551615', public_seq: '1', remaining_ms: 3000};
    const room = {...stamp, event: 'room_snapshot', members: [], configuration: {}};
    const self = {...stamp, event: 'private_snapshot', user_id: '1', private_stream_id: '3', private_seq: '1', actions: [], chat: {}, value: '查验🐺'};
    const json = JSON.stringify(self);
    const parts = [json.slice(0, -4), json.slice(-4)];
    const page = {kind: self.event, event: 'page', ...stamp, private_stream_id: '3', index: 0, last: false, fragment: parts[0]};
    assert.equal(feed.snapshot(room), null);
    assert.equal(feed.unpack(page), null);
    assert.deepEqual(feed.snapshot(feed.unpack({...page, index: 1, last: true, fragment: parts[1]})), {room, self});
    const deadline = feed.deadline;
    feed.calibrate({...self, private_stream_id:'4', remaining_ms:0});
    assert.equal(feed.deadline, deadline);
    feed.calibrate({...self, remaining_ms:100});
    assert.ok(feed.deadline < deadline);
    assert.deepEqual(feed.pair, {room, self});
    feed.unpack(page);
    assert.throws(() => feed.unpack({...page, index: 2}), /incomplete_feed/);
    assert.equal(feed.unpack({...page, room_id: '4'}), null);
    assert.equal(feed.snapshot(room), null);
    const another = new RoomFeed('0', '9');
    another.snapshot(room);
    assert.throws(() => another.snapshot(self), /incomplete_feed/);
    const large = JSON.stringify({...self, value:'甲'.repeat(190000)});
    for (let start=0,index=0;start<large.length;start+=1600,index++) {
        const restored = feed.unpack({...page,index,last:start+1600>=large.length,fragment:large.slice(start,start+1600)});
        if (restored) assert.equal(restored.value.length,190000);
        else assert.ok(start+1600<large.length);
    }
});

test('paired permissions and the most recent clock survive out-of-order delivery', t => {
    let now = 100;
    t.mock.method(performance,'now',()=>now);
    const feed = new RoomFeed('0','1');
    const stamp = {room_id:'0',game_id:'2',window_id:'4',public_seq:'0',private_stream_id:'3'};
    const clock = (version, remaining_ms, fields={}) => feed.calibrate({...stamp,version,remaining_ms,...fields});
    const publish = (version, remaining_ms, fields={}) => {
        const frame = {...stamp,version,remaining_ms,...fields};
        feed.snapshot({...frame,event:'room_snapshot',members:[],configuration:{}});
        feed.snapshot({...frame,event:'private_snapshot',user_id:'1',private_seq:'0',actions:[],chat:{}});
    };
    publish('10',30000);
    clock('13',500);
    now += 100;
    clock('12',24000);
    publish('11',29000);
    assert.equal(feed.pair.room.version,'11');
    assert.equal(feed.deadline,600,'older timing must not reopen the window');
    now += 100;
    clock('13',500);
    assert.equal(feed.deadline,600,'duplicate delivery must not restart the clock');
    clock('16',800,{window_id:'5'});
    assert.equal(feed.deadline,600,'the next window clock does not change current permissions');
    now += 200;
    publish('15',20000,{window_id:'5'});
    assert.equal(feed.deadline,1100,'the new pair uses time already elapsed since calibration');
    clock('19',1,{private_stream_id:'9',window_id:'5'});
    publish('17',2000,{window_id:'5'});
    assert.equal(feed.deadline,2500);
    publish('18',null,{window_id:'5'});
    assert.equal(feed.deadline,null,'settlement can retain the same window ID');
});

test('missing page requests a fresh pair and manual recovery observes the configured retry budget', async t => {
    const original = globalThis.WebSocket;
    let socket;
    const sent = [];
    const emit = data => socket.onmessage({data:JSON.stringify(data)});
    globalThis.WebSocket = class {
        constructor() { socket = this; queueMicrotask(() => emit({event:'hello',connection_id:'1',max_message_bytes:8192,max_chat_bytes:2048,max_chat_codepoints:500})); }
        send(text) {
            const m = JSON.parse(text);
            sent.push(m.op);
            if (m.op === 'room_snapshot') return;
            queueMicrotask(() => emit({...m, ok:true, user_id:'1', token:'a'.repeat(64), room_id:'0'}));
        }
        close() {}
    };
    t.after(() => { globalThis.WebSocket = original; });
    const client = new GameClient('ws://local', {timeout:50, retries:0});
    await client.connect('同桌'); await client.request('create_room');
    const page = {event:'page',room_id:'0',game_id:null,version:'10',kind:'room_snapshot',index:0,last:false,fragment:'{'};
    emit(page); emit({...page,index:2});
    await new Promise(resolve => setTimeout(resolve, 75));
    assert.equal(client.recoveryError?.code,'timeout');
    assert.equal(sent.filter(op => op === 'room_snapshot').length, 1);
    const retry = client.recover();
    emit({op:'room_snapshot',request_id:String(sent.length),ok:true,after_version:'10'});
    await retry;
    assert.equal(client.recoveryError,undefined);
    client.disconnect();
});

test('hosted decisions wait for missing opening history and each announced window’s paired permissions', async t => {
    let socket;
    const syncs = Array.from({length:3}, () => Promise.withResolvers());
    const snapshotRequested = Promise.withResolvers();
    const stamp = {room_id:'0',game_id:null,version:'1',public_seq:'0',remaining_ms:null};
    let syncCount = 0;
    const deliver = fields => socket.onmessage({data:JSON.stringify(fields)});
    const original = globalThis.WebSocket;
    t.after(() => { globalThis.WebSocket = original; });
    globalThis.WebSocket = class {
        constructor() {
            socket = this;
            queueMicrotask(() => deliver({event:'hello',connection_id:'1',max_message_bytes:8192,max_chat_bytes:2048,max_chat_codepoints:500}));
        }
        send(text) {
            const {op,request_id} = JSON.parse(text);
            const after_version = ['sync_events','room_snapshot'].includes(op) ? stamp.version : undefined;
            queueMicrotask(() => {
                deliver({op,request_id,ok:true,user_id:'1',token:'a'.repeat(64),room_id:'0',after_version});
                if (op === 'sync_events') syncs[syncCount++]?.resolve();
                if (op === 'room_snapshot') snapshotRequested.resolve();
            });
        }
        close() {}
    };
    const client = new GameClient('ws://fixture',{timeout:60,retries:2});
    await client.connect('托管席');
    t.after(() => client.disconnect());
    const cursor = {game_id:'2',private_stream_id:'3',public_seq:'1',private_seq:'0'};
    client.recordings = {snapshot:async()=>{}, checkpoint:async()=>({cursor,gap:false}),append:async()=>({gap:false,needsSync:false})};
    const room = () => deliver({...stamp,event:'room_snapshot',running:stamp.game_id!==null,members:[],configuration:{}});
    const hand = () => deliver({...stamp,event:'private_snapshot',user_id:'1',private_stream_id:'3',private_seq:'1',actions:[],chat:{}});
    const publish = () => { room(); hand(); };
    const batch = (event,stream,fields={}) => deliver({...stamp,event,stream,water:'1',events:[],
        ...(stream==='private' ? {private_stream_id:'3'} : {}),...fields});
    publish();
    Object.assign(stamp,{game_id:'2',window_id:'4',version:'2',public_seq:'1',remaining_ms:30000});
    batch('event_batch','private',{private_stream_id:'99'});
    assert.equal(client.historyPending,false,'another membership cannot announce a game');
    batch('event_batch','public');
    assert.equal(client.historyPending,true,'the first deal event supersedes idle permissions before any snapshot');
    // A large chat batch may overtake the automatic opening snapshot without triggering another one.
    const chat={...stamp,version:'3',event:'event_batch',stream:'public',water:'2',events:[{event:'chat',seq:'2',text:'开局'}]};
    const opening={event:'page',kind:'event_batch',room_id:'0',game_id:'2',version:'3',stream:'public',water:'2'};
    deliver({...opening,index:0,last:false,fragment:'{'});
    deliver({...opening,index:1,last:true,fragment:JSON.stringify(chat).slice(1)});
    publish();
    await syncs[0].promise;
    assert.equal(client.feed.sync.needsBoard(client.feed.pair),false,'same-window chat does not require another board');
    assert.equal(client.historyPending,true,'a missing private opening event requires replay even on a continuous connection');
    assert.equal(client.windowChanging,false);
    stamp.version='3';
    batch('sync_batch','public');
    batch('sync_batch','private',{private_stream_id:'99'});
    publish();
    assert.equal(client.historyPending,true,'a fresh pair alone cannot replace a missing private replay');
    await syncs[1].promise;
    batch('sync_batch','private');
    assert.equal(client.historyPending,true,'a retry cannot reuse the public replay from a previous read');
    await syncs[2].promise;
    stamp.version='4';
    batch('sync_batch','public');
    assert.equal(client.historyPending,true);
    batch('sync_batch','private',{events:[{event:'card_dealt',seq:'1',role:'seer'}]});
    assert.equal(client.historyPending,true,'both batches still need their paired snapshot');
    publish();
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(client.historyPending,false);
    assert.equal(syncCount,3);
    assert.equal(client.recoveryError,undefined);
    stamp.version='5';
    batch('event_batch','public',{events:[{event:'chat',seq:'2',text:'本窗发言'}]});
    assert.equal(client.historyPending,false,'ordinary same-window evidence can arrive ahead of a snapshot');
    assert.equal(client.feed.spectatorChatPending,false);
    Object.assign(stamp,{version:'6',window_id:'5'});
    batch('event_batch','public',{events:[{event:'window_opened',seq:'3',window_id:'5'}]});
    assert.equal(client.historyPending,true);
    assert.equal(client.windowChanging,true);
    Object.assign(stamp,{version:'5',window_id:'4'});
    publish();
    assert.equal(client.historyPending,true,'an intervening old-window snapshot cannot restore its actions');
    Object.assign(stamp,{version:'6',window_id:'5'});
    deliver({...stamp,event:'calibration',private_stream_id:'3',version:'8'});
    publish();
    assert.equal(client.historyPending,false,'the playable pair can precede a calibration for its own window');
    assert.equal(client.windowChanging,false);
    Object.assign(stamp,{version:'9',window_id:'6'});
    room();
    assert.equal(client.historyPending,true,'a newer public half cannot grant its predecessor permission');
    assert.equal(client.feed.pairingSameWindow,false);
    hand();
    assert.equal(client.historyPending,false);
    stamp.version='10';
    const header={event:'page',room_id:'0',game_id:'2',version:'10',index:0,last:false,fragment:'{'};
    deliver({...header,kind:'event_batch',stream:'public'});
    assert.equal(client.historyPending,false,'an ordinary same-game fragment does not change permissions');
    const page={...header,kind:'room_snapshot'};
    deliver(page);
    assert.equal(client.historyPending,true);
    assert.equal(client.feed.spectatorChatPending,true,'the page header does not identify the audience');
    assert.equal(client.feed.pairingSameWindow,true,'a frozen local read can continue during public assembly');
    deliver({...page,index:1,last:true,fragment:JSON.stringify({...stamp,event:'room_snapshot',running:true,members:[],configuration:{}}).slice(1)});
    assert.equal(client.historyPending,true);
    assert.equal(client.feed.spectatorChatPending,false,'an unchanged audience can still chat');
    assert.equal(client.feed.pairingSameWindow,true);
    hand();
    assert.equal(client.feed.pairingSameWindow,false);
    assert.equal(client.historyPending,false);
    Object.assign(stamp,{version:'11',window_id:'7'});
    deliver({...stamp,event:'calibration',private_stream_id:'3'});
    assert.equal(client.historyPending,true,'a calibration can be the first notice of a new window');
    publish();
    assert.equal(client.historyPending,false);
    stamp.version='12';
    batch('event_batch','public',{game_id:'1',version:'1',events:[{event:'game_ended',seq:'4'}]});
    assert.equal(client.feed.spectatorChatPending,false,'a previous game cannot change this audience');
    batch('event_batch','public',{events:[{event:'game_ended',seq:'4'}]});
    assert.equal(client.historyPending,true,'settlement can reuse the last window ID');
    assert.equal(client.feed.spectatorChatPending,true,'settlement can precede both snapshots');
    publish();
    assert.equal(client.feed.spectatorChatPending,false);

    client.settings.retries = 0;
    const exhausted = client.recover();
    await snapshotRequested.promise;
    assert.equal(client.historyPending,true,'a missing whole delivery still requires fresh permissions');
    stamp.version='13';
    publish();
    await exhausted;
    assert.equal(syncCount,4,'zero extra retries permits one sync read');
    assert.equal(client.historyPending,false);
    assert.equal(client.recoveryError?.code,'timeout','the seat can proceed with a visible history gap');
});

test('request timers are per send, detached from pushes and retry budget', async t => {
    assert.deepEqual(requestSettings({}), {timeout: 6000, retries: 2});
    assert.equal(requestSettings({VITE_GAME_REQUEST_MAX_RETRIES: '0'}).retries, 0);
    for (const value of ['0', '-1', '3.5', ' ']) assert.throws(() => requestSettings({VITE_GAME_REQUEST_TIMEOUT_MS: value}), /VITE_GAME_REQUEST_TIMEOUT_MS/);
    const original = globalThis.WebSocket;
    let socket;
    globalThis.WebSocket = class { constructor() { socket = this; } send(text) { this.last = JSON.parse(text); } close() {} };
    t.after(() => { globalThis.WebSocket = original; });
    const pushes = [];
    const c = new Connection('ws://local', {timeout: 50, retries: 0}, m => pushes.push(m.event), () => {});
    const emit = m => socket.onmessage({data: JSON.stringify(m)});
    emit({event: 'hello', connection_id: '0', max_message_bytes: 8192, max_chat_bytes: 2048, max_chat_codepoints: 500});
    await c.hello;
    const progress = [];
    const send = op => c.send(op, {}, active => progress.push(active));
    let work = send('reconnect');
    emit({event: 'authenticated', room_pending: true});
    assert.deepEqual(progress, [true, false]);
    emit({ok: true, ...socket.last}); await work;
    work = send('list_rooms'); emit({ok: false, error: 'busy', ...socket.last});
    await assert.rejects(work, /busy/);
    for(const error of [undefined,null,'','  ',12,{bad:'frame'}]){
        let identityForReply;
        const sent=c.send('game_request',{},(active,id)=>{if(active)identityForReply=id;});
        const tracked=c.retiredReceipt(identityForReply,'game A');
        emit({...socket.last,ok:false,error});
        await assert.rejects(sent,{code:'invalid_reply'});
        assert.equal((await tracked).error,'invalid_reply');
    }
    work = send('room_snapshot'); const old = socket.last;
    await assert.rejects(work, /timeout/);
    work = send('room_snapshot');
    emit({ok: true, ...old}); emit({event: 'chat'});
    assert.equal(progress.at(-1), true);
    emit({ok: true, ...socket.last});
    await work;
    assert.equal(progress.at(-1), false);
    assert.deepEqual(pushes, ['authenticated', 'chat']);
    let identity;
    const write=c.send('game_request',{},(active,request)=>{if(active)identity=request;});
    const retired=c.retiredReceipt(identity,'game A');
    const oldWrite=socket.last;
    await assert.rejects(write,/timeout/);
    work=send('game_request');
    emit({ok:true,...oldWrite});
    assert.deepEqual(await retired,{ok:true,...oldWrite});
    assert.equal(progress.at(-1),true);
    emit({ok:true,...socket.last});await work;

    const delayed=c.send('game_request',{},(active,request)=>{if(active)identity=request;});
    const rejection=c.retiredReceipt(identity,'game A');
    await assert.rejects(delayed,/timeout/);
    emit({...socket.last,ok:false,error:{bad:'frame'}});
    assert.equal((await rejection).error,'invalid_reply');

    const interrupted=c.send('game_request',{},(active,request)=>{if(active)identity=request;});
    const disconnected=c.retiredReceipt(identity,'game A');
    work = send('list_rooms'); c.close();
    await assert.rejects(work, /cancelled/);
    await assert.rejects(interrupted,/cancelled/);
    assert.equal(await disconnected,undefined);
    assert.equal(progress.at(-1), false);
});

test('each private history keeps its own cursor and live provenance through duplicate replay',()=>{
    const cursor={game_id:'1',private_stream_id:'2',private_seq:'0',public_seq:'0'};
    const batch={event:'event_batch',game_id:'1',private_stream_id:'2',stream:'private',water:'3',events:[{seq:'1'},{seq:'3'}]};
    assert.equal(advanceCursor(cursor,{...batch,private_stream_id:'3'}),undefined);
    assert.equal(advanceCursor(cursor,{...batch,game_id:'4'}),undefined);
    assert.equal(cursor.private_seq,'0');
    assert.equal(advanceCursor(cursor,batch),'recover');
    assert.equal(cursor.private_seq,'1');
    assert.equal(advanceCursor(cursor,{...batch,event:'sync_batch',truncated:true}),'gap');
    assert.deepEqual([cursor.public_seq,cursor.private_seq],['0','3']);
    const row={stream:'private',event:{seq:'1',sender:'9',text:'原文'},live:true};
    const initial=mergeHistory([], [row],()=> '同名');
    const duplicate={...row,live:false};
    const rows=mergeHistory(initial,[duplicate,{...duplicate,stream:'public'}],()=> '改名');
    assert.deepEqual(rows.map(r=>[r.stream,r.live,r.event.name,r.event.text]),[
        ['public',false,'改名','原文'],['private',true,'同名','原文']]);
});

test('a replay fills holes before and across serial rollover while exact duplicates stay live', () => {
    const row=(seq,stream='public',live=true)=>({stream,live,event:{seq,event:'chat'}});
    const max='18446744073709551615';
    const first=mergeHistory([], [row(max),row('1'),row('6','private')],()=>undefined);
    const merged=mergeHistory(first,[row('0','public',false),row('1','public',false),row('4','private',false)],()=>undefined);
    assert.deepEqual(merged.map(r=>[r.stream,r.event.seq,r.live]),[
        ['public',max,true],['public','0',false],['public','1',true],['private','4',false],['private','6',true],
    ]);
});

async function replayFixture(t) {
    const original=globalThis.WebSocket;
    const requests=[], snapshots=[];
    let socket,hold;
    const deliver=data=>socket.onmessage({data:JSON.stringify(data)});
    globalThis.WebSocket=class {
        constructor(){socket=this;queueMicrotask(()=>deliver({event:'hello',connection_id:'1',max_message_bytes:8192,max_chat_bytes:2048,max_chat_codepoints:500}));}
        send(text){
            const m=JSON.parse(text);
            if(m.op==='sync_events')requests.push(m.data);
            if(m.op==='room_snapshot')snapshots.push(m.request_id);
            const reply=()=>deliver({op:m.op,request_id:m.request_id,ok:true,user_id:'1',token:'a'.repeat(64),room_id:'0',after_version:'2'});
            if(hold && m.op==='sync_events')hold.then(reply);
            else queueMicrotask(reply);
        }
        close(){}
    };
    let cursor;
    const client=new GameClient('ws://fixture',{timeout:1000,retries:0},{
        message:batch=>{
            if (!cursor || !batch.events) return;
            if (advanceCursor(cursor,batch)==='recover') client.recoverGap(batch);
        },
        memoryCursor:()=>cursor,
    });
    t.after(()=>{client.disconnect();globalThis.WebSocket=original;});
    await client.connect('重连席');
    const zero=stream=>({game_id:'2',private_stream_id:stream,public_seq:'0',private_seq:'0'});
    const stamp={room_id:'0',game_id:'2',window_id:'8',public_seq:'0',remaining_ms:50000};
    const publish=(version,stream)=>{
        deliver({...stamp,version,event:'room_snapshot',running:stamp.game_id!==null,members:[],configuration:{}});
        deliver({...stamp,version,event:'private_snapshot',user_id:'1',private_stream_id:stream,private_seq:'0',actions:[],chat:{}});
    };
    return {client,requests,snapshots,deliver,stamp,publish,zero,setCursor:c=>{cursor=c;},holdReplies:p=>{hold=p;}};
}

for(const lost of ['private snapshot','last public page','announced board'])
test('paired board recovery resumes a hosted seat after a missing '+lost,async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const {client,requests,deliver,stamp,publish,zero}=await replayFixture(t);
    const flush=()=>new Promise(resolve=>setImmediate(resolve));
    client.recordings={snapshot:async()=>{},append:async()=>({}),checkpoint:async()=>({cursor:zero('3'),gap:false})};
    const replay=version=>{
        for(const stream of ['public','private'])deliver({...stamp,event:'sync_batch',stream,version,
            ...(stream==='private'?{private_stream_id:'3'}:{}),water:'0',events:[],truncated:false});
        publish(version,'3');
    };
    publish('2','3');
    await flush();
    replay('3');
    await flush();
    assert.equal(client.historyPending,false);
    assert.equal(requests.length,1);
    stamp.window_id='9';
    const clock=version=>deliver({...stamp,version,event:'calibration',private_stream_id:'3'});
    if(lost==='private snapshot')deliver({...stamp,version:'4',event:'room_snapshot',running:true,members:[],configuration:{}});
    else if(lost==='last public page')deliver({room_id:'0',game_id:'2',version:'4',event:'page',kind:'room_snapshot',index:0,last:false,fragment:'{'});
    else clock('4');
    assert.equal(client.historyPending,true);
    t.mock.timers.tick(900);
    clock('5');
    await flush();
    assert.equal(requests.length,1);
    t.mock.timers.tick(100);
    await flush();
    assert.equal(requests.length,2);
    assert.equal(client.historyPending,true);
    assert.equal(client.feed.pair.room.window_id,'8');
    replay('6');
    await flush();
    assert.equal(client.historyPending,false);
    assert.equal(client.feed.pair.room.window_id,'9');
    t.mock.timers.tick(3000);
    await flush();
    assert.equal(requests.length,2);
});

test('paired board recovery requests a missing first pair and cancels on disconnect',async t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const {client,snapshots,stamp,publish}=await replayFixture(t);
    client.recordings={snapshot:async()=>{}};
    stamp.game_id=null;
    t.mock.timers.tick(1000);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(snapshots.length,1);
    publish('3','3');
    t.mock.timers.tick(2000);
    assert.equal(snapshots.length,1);
    await client.request('leave_room');
    await client.request('join_room');
    client.disconnect();
    t.mock.timers.tick(2000);
    assert.equal(snapshots.length,1);
});

test('a blocked checkpoint cannot hold or complete recovery for a replacement private stream',async t=>{
    const {client,requests,deliver,stamp,publish,zero,setCursor}=await replayFixture(t);
    const old=Promise.withResolvers(), reading=Promise.withResolvers();
    t.after(()=>old.resolve());
    client.recordings={snapshot:async()=>{},append:async()=>({}),checkpoint:async(game,stream)=>{
        if(stream==='3'){reading.resolve();await old.promise;}
        return {cursor:zero(stream),gap:stream==='3'};
    }};
    publish('1','3');await reading.promise;
    publish('2','4');await new Promise(resolve=>setImmediate(resolve));
    assert.deepEqual(requests,[zero('4')]);
    old.resolve();await new Promise(resolve=>setImmediate(resolve));
    assert.equal(client.historyPending,true);
    assert.equal(client.recordingGap,false);
    publish('3','4');
    assert.equal(client.historyPending,true);
    for(const stream of ['public','private'])deliver({...stamp,event:'sync_batch',stream,version:'3',
        ...(stream==='private'?{private_stream_id:'4'}:{}),water:'0',events:[],truncated:false});
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(client.historyPending,false);
    assert.equal(client.recoveryError,undefined);
    assert.deepEqual(requests,[zero('4')]);

    // A new window and a missing event can arrive together, even with no usable archive.
    const cursor=zero('4');setCursor(cursor);
    client.recordings.append=client.recordings.checkpoint=async()=>{throw new Error('storage offline');};
    stamp.window_id='9';stamp.public_seq='2';
    deliver({...stamp,event:'event_batch',stream:'public',water:'2',version:'4',
        events:[{event:'window_opened',window_id:'9',seq:'2'}]});
    assert.equal(client.windowChanging,true);
    publish('4','4');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(client.windowChanging,false);
    assert.equal(client.historyPending,true,'the new board still lacks replayed events');
    assert.deepEqual(requests,[zero('4'),zero('4')]);
    deliver({...stamp,event:'sync_batch',stream:'public',version:'5',water:'2',events:[{event:'chat',seq:'1'},{event:'window_opened',seq:'2'}]});
    deliver({...stamp,event:'sync_batch',stream:'private',version:'5',private_stream_id:'4',water:'0',events:[]});
    publish('5','4');
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(cursor.public_seq,'2');
    assert.equal(client.historyPending,false);
    assert.equal(client.recordingGap,true);
    assert.equal(requests.length,2);
});

for (const opening of [true,false])
test('a new live gap during '+(opening?'opening checkpoint':'an older replay receipt')+' still requires replay',async t=>{
    const {client,requests,deliver,stamp,publish,zero,setCursor,holdReplies}=await replayFixture(t);
    const gate=Promise.withResolvers(), tick=()=>new Promise(resolve=>setImmediate(resolve));
    t.after(()=>gate.resolve());
    const cursor={...zero('3'),public_seq:'1'};
    setCursor(cursor);
    client.recordings={
        snapshot:async()=>{if(opening)await gate.promise;},
        checkpoint:async()=>({cursor:{...cursor},gap:false}),
        append:async batch=>({needsSync:batch.event==='event_batch'}),
    };
    const replay=(version,events)=>{
        deliver({...stamp,event:'sync_batch',stream:'public',version,water:stamp.public_seq,events});
        deliver({...stamp,event:'sync_batch',stream:'private',version,private_stream_id:'3',water:'0',events:[]});
        publish(version,'3');
    };
    if(opening){
        stamp.game_id=null;publish('1','3');
        stamp.game_id='2';
    }else holdReplies(gate.promise);
    stamp.public_seq='1';publish('2','3');
    await tick();
    assert.equal(requests.length,opening?0:1);
    if(!opening)replay('3',[]);
    stamp.public_seq='3';
    deliver({...stamp,event:'event_batch',stream:'public',water:'3',version:'4',events:[{event:'chat',seq:'3'}]});
    publish('4','3');
    await tick();
    gate.resolve();await tick();
    assert.equal(client.historyPending,true);
    assert.equal(requests.length,opening?1:2);
    assert.deepEqual(requests.at(-1),{...zero('3'),public_seq:'1'});
    replay('5',[{event:'chat',seq:'2'},{event:'chat',seq:'3'}]);
    await tick();
    assert.equal(client.historyPending,false);
    assert.equal(cursor.public_seq,'3');
    assert.equal(requests.length,opening?1:2);
});

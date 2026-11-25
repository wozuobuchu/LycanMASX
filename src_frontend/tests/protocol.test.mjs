import assert from 'node:assert/strict';
import test from 'node:test';
import { requestSettings } from '../request-settings.mjs';
import { Connection } from '../src/protocol/connection.ts';
import { GameClient } from '../src/protocol/client.ts';
import { serverAddress } from '../src/protocol/servers.ts';
import { RoomFeed } from '../src/protocol/feed.ts';
import { compareSeq, isId } from '../src/protocol/messages.ts';

test('server selection accepts canonical IPv4, IPv6 and DNS endpoints', () => {
    assert.equal(serverAddress('::1','28471',false),'ws://[::1]:28471/ws/game');
    assert.equal(serverAddress('GAME.example','443',true),'wss://game.example/ws/game');
    assert.equal(serverAddress('127.0.0.1','80',false),'ws://127.0.0.1/ws/game');
    for (const host of ['999.0.0.1','127.1','[::1]:42','a@other','example/a','127.0.00.1']) assert.throws(() => serverAddress(host,'443',true));
    for (const port of ['','0','65536','2e2']) assert.throws(() => serverAddress('localhost',port,false));
});

test('paired and paginated feed preserves private scope, water and UTF-8', () => {
    assert.ok(isId('18446744073709551615'));
    assert.deepEqual(['0','1','18446744073709551615'].sort(compareSeq),['18446744073709551615','0','1']);
    for (const invalid of ['01', '18446744073709551616', 0, null]) assert.equal(isId(invalid), false);
    const feed = new RoomFeed('0', '1');
    const stamp = {room_id: '0', game_id: '0', version: '18446744073709551615', public_seq: '1', remaining_ms: 3000};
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
    assert.equal(client.notice, 'timeout');
    assert.equal(sent.filter(op => op === 'room_snapshot').length, 1);
    const retry = client.recover();
    emit({op:'room_snapshot',request_id:String(sent.length),ok:true,after_version:'10'});
    await retry;
    assert.equal(client.notice, '');
    client.disconnect();
});

test('request timers are per send, detached from pushes and retry budget', async t => {
    assert.deepEqual(requestSettings({}), {timeout: 5000, retries: 2});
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
    work = send('room_snapshot'); const old = socket.last;
    await assert.rejects(work, /timeout/);
    work = send('room_snapshot');
    emit({ok: true, ...old}); emit({event: 'chat'});
    assert.equal(progress.at(-1), true);
    emit({ok: true, ...socket.last});
    await work;
    assert.equal(progress.at(-1), false);
    assert.deepEqual(pushes, ['authenticated', 'chat']);
    work = send('list_rooms'); c.close();
    await assert.rejects(work, /cancelled/);
    assert.equal(progress.at(-1), false);
});

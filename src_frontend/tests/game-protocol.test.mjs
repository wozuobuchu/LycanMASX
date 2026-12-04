import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { stripTypeScriptTypes } from 'node:module';
import { actionsFor, observation } from '../src/ai/turn.ts';
import test from 'node:test';
import { gameServer } from './game-server.mjs';
import { openReleaseBrowser } from './release-browser.mjs';

test('Drogon reconnect and IndexedDB recordings in Edge', {timeout: 90000}, async t => {
    const server = await gameServer(t);
    const {origin, context} = await openReleaseBrowser(t);
    // Exercise the TS module API before the room UI is mounted. Only test clients can import it.
    await context.route(/\/modules\/(protocol|storage)\/[a-z]+\.ts$/, async route => {
        const path = new URL(route.request().url()).pathname.slice('/modules/'.length);
        const source = await readFile(new URL('../src/' + path, import.meta.url), 'utf8');
        await route.fulfill({contentType: 'text/javascript', body: stripTypeScriptTypes(source)});
    });
    const page = await context.newPage();
    await page.goto(origin);
    const results = await page.evaluate(async url => {
        const { GameClient } = await import('/modules/protocol/client.ts');
        const { Recordings, LIVE_EVENTS_PER_STREAM } = await import('/modules/storage/recordings.ts');
        const settings = {timeout: 3000, retries: 0};
        async function until(predicate) {
            for (let i = 0; i < 300; i++) {
                if (await predicate()) return;
                await new Promise(resolve => setTimeout(resolve, 20));
            }
            throw new Error('Timed out waiting for ' + predicate);
        }
        const host = new GameClient(url, settings);
        const players = [];
        const recoveries = [], syncs = [];
        try {
            await host.connect('房主');
            const roomId = (await host.request('create_room')).room_id;
            const cmd = (c, data) => c.request('game_request', {data});
            async function join(c) {
                await until(async () => (await c.request('list_rooms')).room_ids.includes(roomId));
                await c.request('switch_room', {room_id:roomId});
                await c.request('join_room');
            }
            const {configuration} = await cmd(host, {action:'get_template', preset:'six_player_open'});
            await cmd(host, {action:'set_template', ...configuration});
            for (let seat = 0; seat < 6; ++seat) {
                const p = new GameClient(url, settings); players.push(p);
                if (seat===0) {
                    const request=p.request.bind(p), recover=p.recover.bind(p);
                    p.request=(op,...args)=>{
                        if(op==='sync_events')syncs.push(p.feed?.pair?.room.game_id);
                        return request(op,...args);
                    };
                    p.recover=(...args)=>{
                        const task=recover(...args);
                        recoveries.push(task);
                        return task;
                    };
                }
                await p.connect({display_name:'玩家' + seat, avatar:[255, 0, 246][seat] ?? 0});
                await join(p);
                await cmd(p, {action:'sit', seat});
                await cmd(p, {action:'ready'});
            }
            await cmd(host, {action:'start'});
            const p = players[0];
            await until(() => p.feed?.pair?.room.running);
            const {game_id: game, private_stream_id: stream} = p.feed.pair.self;
            const old = p.recordings;
            const history = () => old.history(game, stream);
            await until(async () => (await history()).some(e => e.event.event === 'card_dealt'));
            await Promise.all(recoveries);
            if(syncs.length)throw new Error('A complete live deal requested historical delivery during the opening discussion');
            const card = p.feed.pair.self.current_game.role;
            const credentials = p.credentials;
            p.disconnect();
            await p.connect(credentials);
            await until(() => p.feed?.pair?.room.running);
            await Promise.all(recoveries);
            if(!syncs.includes(game))throw new Error('Reconnection skipped event recovery');
            const restored = p.feed.pair.self;
            for (const client of [p, players[1]]) {
                const board = client.feed.pair.room;
                for (const roster of [board.members, board.current_game.participants]) {
                    if (roster.find(member => member.user_id === credentials.user_id)?.avatar !== 255 ||
                        roster.find(member => member.user_id === players[1].credentials.user_id)?.avatar !== 0)
                        throw new Error('Registered avatar lost from member list or frozen game roster');
                }
            }
            const unique = (await history()).filter(e => e.event.event === 'card_dealt').length;
            await p.request('leave_room');
            await join(p);
            await until(() => p.feed?.pair);
            const newStream = p.feed.pair.self.private_stream_id;
            const fresh = new Recordings(url, credentials.recordingKey + '-new-registration', credentials.user_id, roomId);
            const artificial = {...restored, event:'sync_batch', stream:'private', events:[{event:'knowledge',seq:'8'}], water:'8', truncated:true};
            const missing = await fresh.append(artificial);
            await fresh.append(artificial);
            const saved = await fresh.checkpoint(game, stream);
            await fresh.append({...artificial, version:String(BigInt(artificial.version)+1n), events:[], water:'5'});
            const corrected = await fresh.checkpoint(game, stream);
            const archive = new Recordings(url, 'long-game', credentials.user_id, roomId);
            const events = Array.from({length: LIVE_EVENTS_PER_STREAM + 20}, (_, index) => ({
                event:'chat', seq:BigInt.asUintN(64, BigInt(index) - 40n).toString(),
            }));
            await archive.append({...artificial, events, water:events.at(-1).seq});
            await archive.append({...artificial, stream:'public', events:[{event:'game_ended',seq:'1'}], water:'1'});
            const recent = await archive.history(game, stream, true);
            if (recent[0]?.event.event !== 'game_ended' || recent.length !== LIVE_EVENTS_PER_STREAM + 1 ||
                !recent.slice(1).every((row,i) => row.stream === 'private' && row.event.seq === events[i+20].seq) ||
                (await archive.history(game, stream)).length !== events.length + 1) throw new Error('Incorrect per-stream recording tail across rollover');
            const savedFrames = await old.snapshots(game, stream);
            const frame=savedFrames.find(f=>f.room.running), window=frame.room.window_id;
            if (frame.room.current_game.participants.find(member => member.user_id === players[2].credentials.user_id)?.avatar !== 246)
                throw new Error('MiMo avatar lost from the recorded game roster');
            for(const [version,bear] of [['10',false],['11',false],['12',true]]){
                await fresh.snapshot({self:{...frame.self,version},room:{...frame.room,version,current_game:{...frame.room.current_game,bear_roared:bear}}});
            }
            const cut={self:{...frame.self,version:'11'},room:{...frame.room,version:'11'}};
            const evidence=await fresh.windowEvidence(cut,window);
            if(evidence.length!==1 || evidence[0].bearRoared!==false || evidence[0].version!=='10' ||
                (await fresh.windowEvidence({...cut,self:{...cut.self,private_stream_id:newStream}},window)).length)
                throw new Error('Snapshot recall crossed the decision version or private stream');
            const note={window:'8',action:'vote',targets:[2],choice:'',stance:'根据 public#10 改投 2 号',publicSeq:'10',privateSeq:'1'};
            await old.decision(game,stream,{outcome:'已受理',note});
            await old.decision(game,stream,{promptVersion:13,input:JSON.stringify({private:{skills:[{skill:'protect',source:{origin:'granted',seat:3}}]}}),
                note:{...note,stance:'3 号送我守护'}});
            for (let n=0; n<40; ++n) await old.decision(game,stream,{outcome:'等待'});
            const restoredNotes=await old.recentChoices(game,stream);
            if (restoredNotes.length!==1 || restoredNotes[0].stance !== note.stance ||
                (await old.recentChoices(game,newStream)).length || (await fresh.recentChoices(game,stream)).length)
                throw new Error('Private AI stance crossed a stream or registration boundary');
            const bad = new GameClient(url, settings);
            await bad.connect('录像故障');
            await join(bad);
            const hostLogin = host.credentials;
            host.disconnect();
            for (let n = 0; n < 70; ++n) await cmd(bad, {action:'spectator_chat', text:'断线期间 ' + n});
            await host.connect(hostLogin);
            await until(() => host.recordingGap);
            host.disconnect(); await host.connect(hostLogin);
            await until(() => host.recordingGap && host.feed?.pair);
            bad.recordings.snapshot = async () => { throw new Error('QuotaExceededError'); };
            await bad.request('room_snapshot');
            bad.recordings.append = async () => { throw new Error('QuotaExceededError'); };
            await until(() => bad.feed?.pair);
            const own = bad.feed.pair.self;
            await bad.request('sync_events', {data:{game_id:game,public_seq:'0',private_stream_id:own.private_stream_id,private_seq:'0'}});
            await until(() => bad.recordingGap);
            const playable = (await cmd(bad, {action:'get_template'})).ok;
            bad.disconnect();
            // Legacy recordings only stored the raw wire events. Read them back after reopening the archive.
            const legacy=new Recordings(url,'legacy-wire',credentials.user_id,roomId);
            await legacy.append({...artificial,stream:'public',events:[
                {event:'death',seat:3,seq:'70'},
                {event:'window_opened',window_id:window,seq:'71'},
                {event:'card_revealed',seat:2,role:'seer',seq:'72'},
                {event:'death',seat:2,seq:'73'},
            ],water:'73',truncated:true});
            const reopened=new Recordings(url,'legacy-wire',credentials.user_id,roomId);
            const legacyRows=await reopened.history(game,stream);
            return {legacyRows, frame, gap:(await reopened.checkpoint(game,stream)).gap, checks:[
                card === restored.current_game.role, stream === restored.private_stream_id, unique, stream !== newStream,
                (await old.history(game, newStream)).filter(e => e.event.event === 'card_dealt').length,
                (await fresh.history(game, stream)).length, (await history()).length > 0, missing.gap, saved.cursor.private_seq,
                playable, corrected.cursor.private_seq, savedFrames.some(pair => pair.self.current_game?.role === card)]};
        } finally { host.disconnect(); for (const p of players) p.disconnect(); }
    }, server.url);
    assert.deepEqual(results.checks, [true, true, 1, true, 0, 1, true, true, '8', true, '5', true]);
    const {frame,legacyRows,gap}=results;
    const view=query=>JSON.parse(observation(frame,actionsFor(frame),legacyRows,gap,15000,query,''));
    assert.equal(view('3号').historyGap,true);
    assert.equal(view('public#70').recalled[0].event.observed_window,null);
    assert.deepEqual(view('窗口'+frame.room.window_id).recalled.map(row=>row.event.seq),['71','72','73']);
});

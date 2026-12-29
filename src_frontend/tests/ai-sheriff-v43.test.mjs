import test from 'node:test';
import assert from 'node:assert/strict';
import { gameServer } from './game-server.mjs';
import { openReleaseBrowser } from './release-browser.mjs';
import { button } from './room-browser.mjs';
import { addTemporarySeats, hostedRoom, mockDecisions, mockMove, watchRoom } from './hosted-room.mjs';
import { awaitBoard } from './ai-board-report.mjs';
import { delay, skipNight } from './fixtures/ai-dialogue.mjs';

test('two successive sheriffs use their own signup preferences without inference through settlement',
    {timeout:90000},async t=>{
        const server=await gameServer(t), {context,origin}=await openReleaseBrowser(t);
        const trace=watchRoom(context);
        const host=await hostedRoom(context,origin,server,'six_player_open',{spectate:true,sheriff:true});
        const calls=[];
        // Script a two-day match regardless of the shuffle. No deal information enters a model prompt.
        const seats=role=>[...trace.roles].filter(([,r])=>r===role).map(([seat])=>seat).sort((a,b)=>a-b);
        await mockDecisions(context,async (v,route)=>{
            const phase=v.clock.phase, seat=v.private.seat;
            const setter=route.request().postDataJSON().tools.find(t=>t.function.name==='set_speech_direction');
            calls.push({phase,seat,offered:!!setter});
            // A valid model response can arrive well after the old 450 ms fixture idle threshold.
            if(phase==='sheriff_signup' && seat===0)await delay(800);
            if(phase==='sheriff_signup')return [
                {tool:'sheriff_candidacy',args:{standing:seat===seats('werewolf')[0]}},
                {tool:'set_speech_direction',args:{direction:seat===seats('werewolf')[0]?'counterclockwise':'clockwise'}},
            ];
            if(phase==='exile_vote')return {tool:'vote',args:{target:seats('werewolf')[v.clock.day-1]}};
            if(phase==='badge_transfer')return {tool:v.options.find(a=>a.action==='decision').tool,
                args:{choice:'accept',targets:[seats('villager')[0]]}};
            if(v.options.some(a=>a.tool==='end_speak'))return {tool:'end_speak',args:{}};
            return skipNight(v) ?? mockMove(v);
        });
        await addTemporarySeats(host,6,n=>'fake-sheriff-'+n);
        await button(host,'关闭侧栏').click();
        await button(host,'开始发牌').click();
        await host.locator('.live-phase').waitFor();
        assert.equal(await awaitBoard(host,trace,6),'victory');
        t.diagnostic(JSON.stringify({requests:calls.length,byPhase:Object.fromEntries(
            Object.entries(Object.groupBy(calls,c=>c.phase)).map(([phase,rows])=>[phase,rows.length]))}));
        assert.equal(calls.filter(c=>c.phase==='sheriff_signup').length,6);
        assert.equal(trace.accepted.filter(a=>a.phase==='sheriff_signup' && a.action==='sheriff_candidacy').length,6);
        assert.equal(calls.filter(c=>c.phase==='speech_order').length,0);
        assert.ok(calls.every(c=>c.offered));
        const orders=trace.accepted.filter(a=>a.phase==='speech_order');
        assert.deepEqual(orders.map(o=>[o.seat,o.choice,o.targets]),[
            [seats('werewolf')[0],'counterclockwise',[]],[seats('villager')[0],'clockwise',[]]]);
        assert.equal(new Set(orders.map(o=>o.window_id)).size,2);
        assert.equal(trace.rejected.length,0);
    });

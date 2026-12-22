import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import test from 'node:test';
import { templates } from '../src/data/catalog.ts';
import {gameServer} from './game-server.mjs';
import {openReleaseBrowser} from './release-browser.mjs';
import {button} from './room-browser.mjs';
import {addSeat,finishBoard,hostedRoom,mockDecisions,mockMove,recordedDecisionMetrics,watchRoom} from './hosted-room.mjs';

const catalog=[...Object.keys(templates),'custom'];
const requested=process.env.LYCAN_TEST_PRESETS?.split(',') ?? catalog;
assert.ok(requested.length && requested.every(key=>catalog.includes(key)));
// Assign repeat numbers before scheduling so concurrent runs never share a report path.
const counts=new Map();
const runs=requested.map(preset=>{
    const run=(counts.get(preset) ?? 0)+1;
    counts.set(preset,run);
    return {preset,run};
});
for(const {preset,run} of runs) test('hosted AI seats play '+preset+' to settlement'+(run>1?' (run '+run+')':''),{timeout:240000},async t=>{
    const server=await gameServer(t);
    const {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), seats=new Set();
    await mockDecisions(context,view=>{
        seats.add(view.private.seat); trace.lastActivity=Date.now();
        const call=mockMove(view);
        if(call.tool==='speak' && view.options.some(a=>a.tool==='end_speak')) return [{tool:'end_speak',args:{}},call];
        if(call.tool==='faction_chat' && view.options.some(a=>a.skill==='wolf_attack')){
            const ballot=mockMove({...view,options:view.options.filter(a=>a.skill==='wolf_attack')});
            return [ballot,call];
        }
        return call;
    });
    const host=await hostedRoom(context,origin,server,preset,{spectate:true});
    const count=await host.locator('.seat-wrap').count();
    for(let n=0;n<count;++n) await addSeat(host,n,'deepseek','offline-key-'+n%3);
    await button(host,'关闭侧栏').click(); await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    assert.equal(await finishBoard(host,server,trace),'victory');
    assert.ok(seats.size>=count/2 && trace.accepted.some(a=>a.action==='vote') && trace.accepted.some(a=>a.action==='use_skill'));
    const metrics=await recordedDecisionMetrics(host);
    const submitted=new Set(trace.accepted.map(a=>JSON.stringify([a.seat,a.window_id,a.action,a.decision_id])));
    for(let n=0;n<count;n++){
        const m=metrics[n]??={tasks:0,automatic:0,accepted:0,expired:0,invalid:0,invalidCalls:0,timedOut:0};
        const opportunities=[...trace.offered].filter(([,task])=>task[0]===n);
        m.offeredTurns=opportunities.length;
        m.onTimeTurns=opportunities.filter(([key])=>submitted.has(key)).length;
        m.onTimeRate=m.offeredTurns ? m.onTimeTurns/m.offeredTurns : null;
        m.invalidPerRequest=m.tasks ? m.invalid/m.tasks : null;
        const rejected=trace.rejected.filter(a=>a.seat===n);
        m.serverRejections=rejected.length;
        m.duplicateSubmissions=rejected.filter(a=>a.error==='duplicate_action').length;
    }
    const duplicates=trace.rejected.filter(a=>a.error==='duplicate_action');
    assert.deepEqual(duplicates,[]);
    const dir=new URL('../build/test-results/',import.meta.url);
    await mkdir(dir,{recursive:true});
    const file='ai-board-'+preset+(run>1?'-'+run:'')+'.json';
    await writeFile(new URL(file,dir),JSON.stringify({preset,run,count,outcome:'victory',metrics,duplicates:duplicates.length},null,2));
});

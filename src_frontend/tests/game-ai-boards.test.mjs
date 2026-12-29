import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import test from 'node:test';
import { templates } from '../src/data/catalog.ts';
import {gameServer} from './game-server.mjs';
import {openReleaseBrowser} from './release-browser.mjs';
import {button} from './room-browser.mjs';
import {awaitBoard,boardReport} from './ai-board-report.mjs';
import {addTemporarySeats,hostedRoom,mockDecisions,mockMove,recordedDecisionMetrics,watchRoom} from './hosted-room.mjs';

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
    const start=performance.now();
    const server=await gameServer(t);
    const {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), seats=new Set();
    await mockDecisions(context,view=>{
        seats.add(view.private.seat);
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
    await addTemporarySeats(host,count,n=>'offline-key-'+n%3);
    await button(host,'关闭侧栏').click();
    const setupMs=Math.round(performance.now()-start);
    await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    const dir=new URL('../build/test-results/',import.meta.url);
    await mkdir(dir,{recursive:true});
    const file='ai-board-'+preset+(run>1?'-'+run:'')+'.json';
    let outcome, report;
    try {
        outcome=await awaitBoard(host,trace,count);
    } finally {
        const metrics=await recordedDecisionMetrics(host);
        report=boardReport(trace,count,metrics);
        await writeFile(new URL(file,dir),JSON.stringify({preset,run,outcome,setupMs,...report},null,2));
    }
    assert.equal(outcome,'victory');
    assert.ok(seats.size>=count/2 && trace.accepted.some(a=>a.action==='vote') && trace.accepted.some(a=>a.action==='use_skill'));
    assert.ok(trace.offered.size>0);
    for(const field of ['unsettled','pending','rejections','unmatched']) assert.deepEqual(report[field],[],file+' '+field);
});

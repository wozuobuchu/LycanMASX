import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import test from 'node:test';
import {templates} from '../src/data/templates.ts';
import {gameServer} from './game-server.mjs';
import {openReleaseBrowser} from './release-browser.mjs';
import {button} from './room-browser.mjs';
import {addSeat,finishBoard,hostedRoom,mockDecisions,mockMove,watchRoom} from './hosted-room.mjs';

const catalog=[...Object.keys(templates),'custom'];
const requested=process.env.LYCAN_TEST_PRESETS?.split(',') ?? catalog;
assert.ok(requested.length && requested.every(key=>catalog.includes(key)));
for(const preset of requested) test('hosted AI seats play '+preset+' to settlement',{timeout:240000},async t=>{
    const server=await gameServer(t);
    const {context,origin}=await openReleaseBrowser(t);
    const trace=watchRoom(context), seats=new Set();
    await mockDecisions(context,view=>{
        seats.add(view.private.seat); trace.lastActivity=Date.now();
        return mockMove(view);
    });
    const host=await hostedRoom(context,origin,server,preset,{spectate:true});
    const count=await host.locator('.seat-wrap').count();
    for(let n=0;n<count;++n) await addSeat(host,n,'deepseek','offline-key-'+n%3);
    await button(host,'关闭侧栏').click(); await button(host,'开始发牌').click();
    await host.locator('.live-phase').waitFor();
    assert.equal(await finishBoard(host,server,trace),'victory');
    assert.ok(seats.size>=count/2 && trace.accepted.some(a=>a.action==='vote') && trace.accepted.some(a=>a.action==='use_skill'));
    const metrics=await host.evaluate(async()=>{
        const db=await new Promise((ok,fail)=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
        const entries=await new Promise((ok,fail)=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
        db.close();
        const bySeat={};
        for(const e of entries){
            const seat=JSON.parse(e.input).private.seat;
            const m=bySeat[seat]??={tasks:0,accepted:0,expired:0,invalid:0,timedOut:0};
            m.tasks++;
            if(e.outcome==='已受理')m.accepted++;
            if(e.outcome==='已过期')m.expired++;
            if(e.outcome.includes('不合法') || e.outcome==='工具或参数不符')m.invalid++;
            if(e.outcome==='请求超时')m.timedOut++;
        }
        return bySeat;
    });
    const submitted=new Set(trace.accepted.map(a=>JSON.stringify([a.seat,a.window_id,a.action,a.decision_id])));
    for(let n=0;n<count;n++){
        const m=metrics[n]??={tasks:0,accepted:0,expired:0,invalid:0,timedOut:0};
        const opportunities=[...trace.offered].filter(([,task])=>task[0]===n);
        m.offeredTurns=opportunities.length;
        m.onTimeTurns=opportunities.filter(([key])=>submitted.has(key)).length;
        m.onTimeRate=m.offeredTurns ? m.onTimeTurns/m.offeredTurns : null;
        m.invalidPerRequest=m.tasks ? m.invalid/m.tasks : null;
        m.duplicateSubmissions=trace.rejected.filter(a=>a.seat===n && a.error==='duplicate_action').length;
    }
    const duplicates=trace.rejected.filter(a=>a.error==='duplicate_action');
    assert.deepEqual(duplicates,[]);
    const dir=new URL('../build/test-results/',import.meta.url);
    await mkdir(dir,{recursive:true});
    await writeFile(new URL('ai-board-'+preset+'.json',dir),JSON.stringify({preset,count,outcome:'victory',metrics,duplicates:duplicates.length},null,2));
});

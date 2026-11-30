// Explicit paid integration. This file is never imported by the build, mock suite or game suite.
import assert from 'node:assert/strict';
import { readdir, readFile, mkdir, writeFile } from 'node:fs/promises';
import test from 'node:test';
import { gameServer } from './game-server.mjs';
import { openReleaseBrowser } from './release-browser.mjs';
import { addSeat, hostedRoom, selectDeal, watchRoom } from './hosted-room.mjs';
import { button } from './room-browser.mjs';
import { campaignStage, verifyElection } from './election-evidence.mjs';

const endpoints=new Map([['https://api.deepseek.com/chat/completions','deepseek'],['https://api.openai.com/v1/responses','openai']]);
test('explicit live mixed game via the released human AI management drawer',{timeout:900000},async t=>{
    const server=await gameServer(t);
    const {context,origin}=await openReleaseBrowser(t);
    const election=process.argv.includes('--election');
    const trace=watchRoom(context);
    const counts={deepseek:0,openai:0}, pending=new Set();
    let lastActivity=Date.now(), unaffordable=false;
    const report={source:origin,platform:process.platform,node:process.version,browser:context.browser().version(),counts,accepted:trace.acceptedCounts,
        seats:{deepseek:election?5:4,openai:1,scriptedHuman:election?0:1,humanObservers:election?1:0},models:{},outcome:null,completed:false};
    t.after(async()=>{
        const dir=new URL('../build/test-results/',import.meta.url);
        await mkdir(dir,{recursive:true});
        await writeFile(new URL('ai-live-'+Date.now()+'.json',dir), JSON.stringify(report,null,2));
        console.log(JSON.stringify(report));
    });
    await context.route(url=>endpoints.has(url.href),async route=>{
        const vendor=endpoints.get(route.request().url());
        if (++counts[vendor]>(vendor==='openai'?32:140)) { unaffordable=true; await route.abort(); return; }
        pending.add(route.request()); lastActivity=Date.now(); await route.continue();
    });
    for(const event of ['requestfailed','requestfinished'])context.on(event,req=>{if(pending.delete(req))lastActivity=Date.now();});
    const keysDir=new URL('../apikey/',import.meta.url);
    const filenames=await readdir(keysDir);
    const credentials={};
    for(const vendor of ['openai','deepseek']){
        const matching=filenames.filter(name=>name.toLowerCase().includes(vendor));
        assert.equal(matching.length,1);
        const key=(await readFile(new URL(encodeURIComponent(matching[0]),keysDir),'utf8')).trim();
        assert.ok(/^sk-[A-Za-z0-9_-]+$/.test(key),'Expected provider credential');
        credentials[vendor]=key;
    }
    let host;
    if(election){
        host=await selectDeal(context,origin,server,trace,{spectate:true,sheriff:true,accept:roles=>roles.get(5)==='werewolf',
            credentials:n=>{const provider=n===5?'openai':'deepseek';return {provider,key:credentials[provider]};}});
    }else{
        host=await hostedRoom(context,origin,server);
        for(let n=1;n<=5;n++){
            const vendor=n===5?'openai':'deepseek';
            try {await addSeat(host,n,vendor,credentials[vendor]);} catch {throw new Error('Unable to configure '+vendor+' seat '+n);}
        }
        await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await host.locator('.live-phase').waitFor();
    }
    let previous;
    while(!await host.locator('[data-outcome]').count()){
        assert.ok(!unaffordable,'Live call budget reached');
        const win=await host.locator('.live-phase').getAttribute('data-window',{timeout:400}).catch(()=>null);
        if(!win)continue;
        if(win!==previous){previous=win;lastActivity=Date.now();}
        await host.evaluate(async()=>{
            const card=document.querySelector('.turn-card');
            if(!card)return;
            const target=document.querySelector('[data-target-seat]:not([data-target-seat="0"])');
            if(target && !document.querySelector('[data-target-seat][aria-pressed=true]'))target.click();
            await Promise.resolve();
            const button=card.dataset.action==='end_speech' || card.dataset.skill==='self_destruct'
                ? card.querySelector('[data-skip]') : card.querySelector('[data-accept]:enabled')??card.querySelector('[data-skip]');
            if(button && !button.disabled)button.click();
        });
        if(!pending.size && Date.now()-Math.max(lastActivity,trace.lastActivity)>(election?7500:3000) && win===await host.locator('.live-phase').getAttribute('data-window',{timeout:300}).catch(()=>null)) {
            await server.advance();lastActivity=Date.now();
        }
        await new Promise(resolve=>setTimeout(resolve,250));
    }
    report.outcome=await host.locator('[data-outcome]').getAttribute('data-outcome');
    report.models=await host.evaluate(async()=>{
        const entries=await new Promise((resolve,reject)=>{
            const open=indexedDB.open('lycan-game-recordings');
            open.onsuccess=()=>{const db=open.result;const r=db.transaction('decisions').objectStore('decisions').getAll();
                r.onsuccess=()=>{resolve(r.result);db.close();};r.onerror=()=>reject(r.error);};open.onerror=()=>reject(open.error);
        });
        const models={};
        for(const e of entries){
            const m=models[e.provider]??={model:e.model,accepted:0,failed:0,inputTokens:0,outputTokens:0,queueMs:0,inferenceMs:0,cost:null};
            if(e.outcome==='已受理')m.accepted++;
            if(!e.result.ok)m.failed++;
            m.inputTokens+=e.result.inputTokens??0;m.outputTokens+=e.result.outputTokens??0;
            m.queueMs+=e.queuedMs;m.inferenceMs+=Math.max(0,e.elapsedMs-e.queuedMs);
        }
        return models;
    });
    assert.equal(report.outcome,'victory');
    assert.ok(counts.deepseek>0 && counts.openai>0 && ['game_chat','vote','use_skill'].every(action=>report.accepted[action]>0));
    assert.ok(report.models.deepseek?.accepted>0 && report.models.openai?.accepted>0,'Both vendors submitted server-accepted decisions');
    if(election){
        report.election=trace.accepted.filter(a=>campaignStage(a.phase,a.voteKind)).map(({seat,window_id,phase,night,voteKind,action,channel,standing,text,target})=>({seat,window_id,phase,night,voteKind,action,channel,standing,text,target}));
        report.eligibleVoters=[...trace.electionVoters].map(([window,seats])=>({window,seats:[...seats]}));
        report.wolfDiscussion=trace.accepted.filter(a=>a.channel==='faction' || a.skill==='wolf_attack').map(({seat,window_id,action,text,targets})=>({seat,window_id,action,text,targets}));
        const exchanges=await host.evaluate(async()=>{
            const db=await new Promise((ok,fail)=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
            const entries=await new Promise((ok,fail)=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);}); db.close();
            return entries.filter(e=>e.outcome==='已受理' && e.result.ok).flatMap(e=>{
                const v=JSON.parse(e.input), move=e.result.move;
                if(v.options[move.option].channel!=='faction')return [];
                return [{provider:e.provider,seat:v.private.seat,window_id:v.clock.window,text:move.text,heard:v.history.flatMap(h=>h.recent).filter(r=>r.channel==='faction' && r.window_id===v.clock.window && r.seat!==v.private.seat).map(r=>r.text)}];
            });
        });
        report.wolfExchanges=exchanges;
        report.electionEvidence=verifyElection(report);
    }
    report.completed=true;
});

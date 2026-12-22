import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import test, {after} from 'node:test';
import { gameServer } from './game-server.mjs';
import { openReleaseBrowser } from './release-browser.mjs';
import { button, configure, createTable, enter, seatAndReady, tablePresets } from './room-browser.mjs';

// Count skills only after the server accepts the request corresponding to the offered action.
function observeSkills(context) {
    const accepted = new Set();
    context.on('page', page=>page.on('websocket', socket=>{
        let actions = [];
        const pending = new Map();
        socket.on('framesent', ({payload})=>{
            const {op,data,request_id} = JSON.parse(payload);
            if (op!=='game_request' || !data?.targets?.length) return;
            const offered = actions.find(a=>a.skill && a.action===data.action &&
                (data.action==='decision' ? a.decision_id===data.decision_id : a.skill_instance_id===data.skill_instance_id));
            if (offered) pending.set(request_id,offered.skill);
        });
        socket.on('framereceived', ({payload})=>{
            const message = JSON.parse(payload);
            if (message.event==='private_snapshot') actions=message.actions;
            const skill = pending.get(message.request_id);
            if (skill) {
                if (message.ok===true) accepted.add(skill);
                pending.delete(message.request_id);
            }
        });
    }));
    return accepted;
}

// All player choices go through the release table controls. The fixture clock advances idle deadlines.
async function playBoard(host, pages, server, preset) {
    const seats = await Promise.all(pages.map(async (page,seat) => {
        const hand = page.locator('[data-hand]');
        await hand.waitFor();
        return {seat, faction: await hand.getAttribute('data-faction'), role:await hand.getAttribute('data-hand')};
    }));
    const enemies = seats.filter(s=>s.faction !== '1').map(s => s.seat);
    // Six-player open has no antidote or guard, so a wolf attack can exercise the hunter's response.
    const hunter = preset==='six_player_open' ? seats.find(s=>s.role==='hunter')?.seat : undefined;
    let casts = 0;
    for (let n=0; n<500; ++n) {
        const view = await host.evaluate(() => {
            const el = document.querySelector('.live-phase');
            return el ? {id:el.dataset.window,phase:el.dataset.phase} : null;
        });
        if (!view) {
            const result = host.locator('[data-outcome]');
            assert.ok(await result.evaluate(el => el.open));
            assert.equal(await result.getAttribute('data-outcome'),'victory');
            assert.equal(await result.locator('ol > li').count(),pages.length);
            const personalResult = pages[0].locator('[data-outcome="victory"]');
            await personalResult.getByText(/^你(?:获胜了|未获胜)$/).waitFor();
            return {windows:n, casts};
        }
        const sent = await Promise.all(pages.map((page, seat) => page.evaluate(async ({view,enemies,seat,hunter}) => {
            // Give background tabs a moment to receive the same paired window as the observer.
            for (let i=0;i<15 && document.querySelector('.live-phase')?.dataset.window !== view.id;++i)
                await new Promise(r => setTimeout(r,20));
            if (document.querySelector('.live-phase')?.dataset.window !== view.id) return 0;
            const poison = document.querySelector('[data-ability="poison"]:enabled');
            if (poison && poison.getAttribute('aria-pressed')!=='true') { poison.click(); await Promise.resolve(); }
            const card=document.querySelector('.turn-card');
            if (!card) return 0;
            const {action,skill}=card.dataset;
            let confirm=true;
            if (action==='vote' || ['wolf_attack','shoot','inspect_alignment','protect','poison','antidote'].includes(skill)) {
                const seats=[...document.querySelectorAll('[data-target-seat]')];
                const preferred=skill==='wolf_attack' && hunter!==undefined ? [hunter,...enemies] : enemies;
                const target=preferred.map(e=>seats.find(el=>Number(el.dataset.targetSeat)===e)).find(Boolean) ?? seats[0];
                if (target && target.getAttribute('aria-pressed')!=='true') target.click();
                if (!target) confirm=false;
            } else if (action==='sheriff_candidacy') confirm=seat===0;
            else if (action==='decision' && card.querySelector('[data-skip]').disabled) {
                card.querySelector('.chips button')?.click();
            } else confirm=false;
            await Promise.resolve();
            const submit=card.querySelector(confirm ? '[data-accept]' : '[data-skip]');
            if (submit.disabled) return 0;
            submit.click(); return 1;
        },{view,enemies,seat,hunter})));
        casts += sent.reduce((a,b)=>a+b,0);
        // Stop waiting as soon as the last submission changes the window. Only idle windows need the fixture clock.
        const idle = await host.evaluate(id => new Promise(resolve => {
            const current = () => document.querySelector('.live-phase')?.dataset.window === id;
            if (!current()) return resolve(false);
            const finish = () => { observer.disconnect(); clearTimeout(timer); resolve(current()); };
            const observer = new MutationObserver(() => { if (!current()) finish(); });
            observer.observe(document.body,{subtree:true,childList:true,attributes:true,attributeFilter:['data-window']});
            const timer = setTimeout(finish,140);
        }),view.id);
        if (idle) {
            await server.advance();
            await host.waitForFunction(id=>document.querySelector('.live-phase')?.dataset.window !== id,view.id,{timeout:7000,polling:30});
        }
    }
    throw new Error('No normal settlement after 500 windows: '+(await host.locator('main').innerText()).slice(0,1100));
}

const catalog = [...tablePresets,'custom'];
const requested = process.env.LYCAN_TEST_PRESETS?.split(',') ?? catalog;
assert.ok(requested.length && requested.every(key => catalog.includes(key)));
// Each group owns thirteen tabs. Bound their number even when the suite permits more concurrent cases.
const groups = Math.min(2,requested.length);
const boards = [];
let startedAt, completedAt, edge;
after(async () => {
    if (!startedAt) return;
    const directory=new URL('../build/test-results/',import.meta.url);
    await mkdir(directory,{recursive:true});
    const filename='matches-'+startedAt.replace(/[:.]/g,'-')+'.json';
    const finished=boards.filter(Boolean);
    await writeFile(new URL(filename,directory),JSON.stringify({startedAt,completedAt,platform:process.platform,
        node:process.version,edge,requested,complete:finished.length===requested.length,boards:finished},null,2)+'\n');
    console.log('Per-board results:',filename);
});

for(let group=0;group<groups;group++) test('finish and redeal through the browser UI, group '+(group+1)+'/'+groups, {timeout:3600000}, async t => {
    startedAt ??= new Date().toISOString();
    t.after(()=>{completedAt=new Date().toISOString();});
    const server=await gameServer(t);
    const {context,origin}=await openReleaseBrowser(t);
    edge=context.browser().version();
    const accepted=observeSkills(context);
    const {host,pages}=await createTable(context,origin,server.url,{}, {admin:true});
    for (let index=group;index<requested.length;index+=groups) {
        const key=requested[index];
        if (index!==group) {
            await button(host,'房间管理').click();
            host.once('dialog',d=>d.accept()); await button(host,'关闭房间').click();
            await button(host,'创建房间').click(); await host.locator('.live-table').waitFor();
            const room=await host.locator('.live-table').getAttribute('data-room');
            await Promise.all(pages.map(p=>enter(p,room)));
        }
        await configure(host,key === 'custom' ? 'awakened_witch' : key,key === 'custom');
        const count=await host.locator('.seat-wrap').count();
        await seatAndReady(pages,count);
        await button(host,'开始发牌').click();
        await host.locator('.live-phase').waitFor();
        const first=await host.locator('.live-table').getAttribute('data-game');
        accepted.clear();
        const evidence=await playBoard(host,pages.slice(0,count),server,key);
        const required={standard:['inspect_alignment','poison'],wolf_king_guard:['protect'],six_player_open:['shoot']};
        for (const skill of required[key] ?? []) assert.ok(accepted.has(skill),key+' missing an accepted '+skill);
        evidence.acceptedSkills=[...accepted].sort();
        assert.ok(evidence.casts>0,'At least one browser action was submitted');
        await seatAndReady(pages,count);
        assert.ok(await host.locator('[data-outcome]').evaluate(el => el.open));
        await host.locator('[data-outcome][open] summary').click();
        await button(host,'开始发牌').click();
        await host.waitForFunction(id=>document.querySelector('.live-table')?.dataset.running==='true' &&
            document.querySelector('.live-table').dataset.game!==id,first);
        assert.equal(await host.locator('[data-outcome]').count(),0);
        boards[index]={preset:key,group:group+1,seats:count,game:first,outcome:'victory',nextGame:await host.locator('.live-table').getAttribute('data-game'),...evidence};
        console.log('Victory and redeal:',key,JSON.stringify(evidence));
    }
});

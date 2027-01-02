import { button, configure, player } from './room-browser.mjs';
import { isSpeechSkill } from '../src/protocol/actions.ts';
import { RoomFeed } from '../src/protocol/feed.ts';
import { latestSpeech, raw } from './fixtures/ai-dialogue.mjs';
import { campaignStage } from './election-evidence.mjs';

export async function hostedRoom(context, origin, server, preset = 'six_player_open', options = {}) {
    const host = await player(context,origin,server.url,'真人房主');
    await button(host,'创建房间').click();
    await host.locator('.live-table').waitFor();
    await configure(host,preset === 'custom' ? 'awakened_witch' : preset,preset==='custom',options.sheriff);
    if (!options.spectate) {
        await host.locator('[data-sit="0"]').click();
        await button(host,'准备').click();
        await button(host,'取消准备').waitFor();
    }
    await host.locator('#tool-handle').click();
    await host.locator('#tool-ai').click();
    return host;
}

export const tab = (page, name) => page.getByRole('tab',{name,exact:true});
export const botRow = (page, n) => page.getByRole('listitem').filter({has:page.getByRole('checkbox',{name:'选择 AI-'+n,exact:true})});
export async function openSeat(page,n) {
    const toggle = button(page,'管理 AI-'+n);
    if (await toggle.getAttribute('aria-expanded') !== 'true') await toggle.click();
    return botRow(page,n);
}

// Gate the test page's dedicated workers before any model request can reach a provider.
export async function holdDecisions(page) {
    await page.evaluate(() => {
        const send = Worker.prototype.postMessage;
        const waiting = [];
        Worker.prototype.postMessage = function(message,...args) {
            if (message.kind !== 'decision') return send.call(this,message,...args);
            waiting.push(() => send.call(this,message,...args));
        };
        window.releaseModelRequests = () => {
            Worker.prototype.postMessage = send;
            for (const resume of waiting.splice(0)) resume();
        };
    });
}
export async function addProfile(host, n, provider, key, options = {}) {
    await tab(host,'AI 配置').click();
    await button(host,'新增 AI').click();
    await host.getByLabel('AI 昵称').fill('AI-'+n);
    await host.getByLabel('模型厂商').selectOption(provider);
    await host.getByLabel('模型 API Key').fill(key);
    if (options.effort) await host.getByRole('radio',{name:options.effort,exact:true}).check();
    if (!options.remember) await host.getByLabel('保存位置').selectOption({label:'仅当前页面'});
    await button(host,'保存配置').click();
    await host.getByText(options.remember ? '已保存到本机' : '已添加到本页',{exact:true}).waitFor();
}

export async function addSeat(host, n, provider, key, options = {}) {
    await addProfile(host,n,provider,key,options);
    await tab(host,'房间调度').click();
    for (const box of await host.getByRole('list',{name:'AI 名单'}).getByRole('checkbox',{checked:true}).all()) await box.uncheck();
    const row = botRow(host,n);
    await row.getByRole('checkbox').check();
    await button(host,'拉入当前房间').click();
    await row.getByRole('status').filter({hasText:'观战'}).waitFor();
    await button(host,'入座并准备').click();
    await row.getByRole('status').filter({hasText:new RegExp(n+' 号席.*已准备')}).waitFor();
}

// In a fresh room use the release editor and its multi-select dispatch once for the whole table.
// Individual editor, selection and persistence tests keep using addProfile and addSeat.
export async function addTemporarySeats(host, count, keyForSeat) {
    await tab(host,'AI 配置').click();
    const add=host.locator('#add-ai');
    for(let n=0;n<count;n++){
        await add.evaluate(el=>el.click());
        await host.getByLabel('AI 昵称').fill('AI-'+n);
        await host.getByLabel('模型 API Key').fill(keyForSeat(n));
        await host.getByLabel('保存位置').selectOption({label:'仅当前页面'});
        await host.locator('#ai-content form').evaluate(form=>form.requestSubmit());
        await host.getByText('已添加到本页',{exact:true}).waitFor();
    }
    await tab(host,'房间调度').click();
    await host.getByRole('checkbox',{name:'全选'}).check();
    await button(host,'拉入当前房间').click();
    const waitForRoster=ready=>host.waitForFunction(({count,ready})=>{
        const rows=Array.from(document.querySelectorAll('[data-hosted="true"]'));
        return rows.length===count && rows.every((row,n)=>
            row.querySelector('.name strong')?.textContent==='AI-'+n &&
            row.querySelector('.name [role="status"]')?.textContent.trim()===(ready ? n+' 号席 已准备' : '观战'));
    },{count,ready});
    await waitForRoster(false);
    await button(host,'入座并准备').click();
    await waitForRoster(true);
}

export function mockMove(view) {
    const options = view.options;
    const seat = view.private.seat;
    const first = a => options.find(a);
    const faction = first(a=>a.channel==='faction');
    const speech = first(a=>a.tool==='speak');
    const chat = raw(view);
    const own = chat.filter(e=>e.event==='chat' && e.seat===seat && e.window_id===view.clock.window);
    const other = chat.filter(e=>e.event==='chat' && e.seat!==seat);
    const propose = faction && view.clock.step==='wolves' && !own.some(e=>e.channel==='faction');
    const choice = (propose && faction) || (!latestSpeech(view,chat) && speech) || first(a=>a.action==='end_speech') ||
        first(a=>a.action==='decision') || first(a=>a.action==='vote') || first(a=>a.action==='sheriff_candidacy' && view.clock.phase==='sheriff_signup') ||
        first(a=>a.action==='use_skill' && !isSpeechSkill(a,view.clock.phase)) ||
        first(a=>a.action==='pass') || first(a=>a.action==='wait') || options[0];
    const targets = (choice.candidates ?? []).filter(s=>s!==null);
    let text = '', value = '';
    let selected = [];
    if (choice.channel==='faction') text = other.some(e=>e.channel==='faction') ? '收到狼队建议，考虑另一个刀口。' : '狼队提议先看 2 号的发言。';
    if (choice.tool === 'speak') text = '我是 '+seat+' 号。'+ (other.filter(e=>e.channel==='game').at(-1)?.text ?? '我想听后续发言。').slice(0,70);
    if (choice.action==='vote') selected = targets.slice(0,1);
    if (choice.action==='sheriff_candidacy') value=String(choice.standing.includes(true) && seat<=3);
    if (choice.action==='use_skill' || choice.action==='decision') {
        value = choice.choices?.[0] ?? choice.selected_skills?.[0] ?? '';
        selected = value === 'reject' ? [] : targets.slice(0,choice.min_targets ?? 0);
    }
    const args = {};
    if (text) args.text = text;
    if (choice.action === 'vote') args.target = selected[0] ?? null;
    if (choice.action === 'sheriff_candidacy') args.standing = choice.standing.length === 1 ? choice.standing[0] : value === 'true';
    if (choice.choices) args.choice = value;
    if (choice.selected_skills) args.selected_skill = value;
    if (choice.max_targets) args.targets = selected;
    if (choice.helper_count) args.helpers = choice.helpers.slice(0,choice.helper_count);
    return {tool:choice.tool,args};
}

export async function mockDecisions(context, choose, usage) {
    await context.route('https://api.deepseek.com/chat/completions',async route=>{
        const body=route.request().postDataJSON();
        const view=JSON.parse(body.messages.find(m=>m.role==='user').content);
        // Local utilities are offered only through the provider's tool definitions.
        const options=new Map(view.options.map(a=>[a.tool,a]));
        view.options=body.tools.map(({function:{name,description}})=>{
            const option=options.get(name) ?? {tool:name,action:name};
            Object.defineProperty(option,'description',{value:description});
            return option;
        });
        const call=await choose(view,route);
        if (!call) return;
        const calls=[call].flat().map((step,i)=>({id:'call_'+i,type:'function',function:{name:step.tool,arguments:JSON.stringify(step.args)}}));
        await route.fulfill({json:{id:'offline',model:body.model,created:1,usage,choices:[{index:0,finish_reason:calls.length?'tool_calls':'stop',
            message:calls.length?{role:'assistant',content:null,tool_calls:calls}:{role:'assistant',content:'继续旁听。'}}]}}).catch(()=>{});
    });
}

export const opportunityKey = ({game_id,seat,window_id,action,decision_id}) =>
    JSON.stringify([game_id,seat,window_id,action,decision_id]);

// Each socket owns its request IDs. Read receipts independently of model responses.
export function watchRoom(context) {
    const trace={accepted:[],acceptedCounts:{},rejected:[],pending:new Set(),settled:new Set(),
        roles:new Map(),offered:new Map(),electionVoters:new Map(),lastActivity:Date.now()};
    context.on('page',page=>page.on('websocket',socket=>{
        let wire, room, paired;
        const sent=new Map();
        socket.on('framesent',({payload})=>{
            const m=JSON.parse(payload);
            if (m.data?.action && m.data.game_id!==undefined) {
                const view=paired?.hand.game_id===m.data.game_id && paired.hand.window_id===m.data.window_id ? paired : undefined;
                const offered=view?.hand.actions.find(a=>a.action===m.data.action && a.decision_id===m.data.decision_id && a.skill_instance_id===m.data.skill_instance_id);
                const board=view?.board.current_game;
                const request={seat:view?.hand.current_game?.seat,phase:board?.phase,night:board?.night,voteKind:board?.vote?.kind,
                    skill:offered?.skill,channel:offered?.channel,...m.data,requestId:m.request_id,sentAt:Date.now()};
                sent.set(m.request_id,request);
                trace.pending.add(request);
            }
        });
        socket.on('framereceived',({payload})=>{
            let m=JSON.parse(payload);
            if(['room_snapshot','private_snapshot','page'].includes(m.event)){
                if(wire?.roomId!==m.room_id){wire=new RoomFeed(m.room_id,'');room=paired=undefined;}
                m=wire.unpack(m);
                if(!m)return;
            }
            if (m.event==='room_snapshot') {
                if((!room || BigInt(m.version)>BigInt(room.version)) && (!paired || BigInt(m.version)>BigInt(paired.board.version))) room=m;
            }
            if (m.event==='private_snapshot') {
                if(!room || !['room_id','game_id','window_id','version','public_seq'].every(key=>room[key]===m[key])) return;
                paired={board:room,hand:m};
                const board=room.current_game, self=m.current_game, actions=m.actions;
                room=undefined;
                if (!self && m.last_result?.seat!=null) trace.settled.add(m.last_result.seat);
                if (self) {
                    trace.roles.set(self.seat,self.role);
                    if(campaignStage(board?.phase,board?.vote?.kind)==='vote' && actions.some(a=>a.action==='vote')){
                        const eligible=trace.electionVoters.get(m.window_id) ?? new Set();
                        eligible.add(self.seat);trace.electionVoters.set(m.window_id,eligible);
                    }
                    for(const a of actions.filter(a=>['vote','end_speech','decision'].includes(a.action) ||
                        a.action==='sheriff_candidacy' && a.standing.includes(true))) {
                        const task={game_id:m.game_id,seat:self.seat,window_id:m.window_id,phase:board?.phase,
                            action:a.action,decision_id:a.decision_id,offeredAt:Date.now()};
                        const key=opportunityKey(task);
                        if (!trace.offered.has(key)) trace.offered.set(key,task);
                    }
                }
            }
            if (!sent.has(m.request_id)) return;
            const request=sent.get(m.request_id);
            trace.pending.delete(request);
            const receipt={...request,receivedAt:Date.now(),error:m.error};
            if(m.ok){
                trace.accepted.push(receipt);
                trace.acceptedCounts[receipt.action]=(trace.acceptedCounts[receipt.action]??0)+1;
            }else trace.rejected.push(receipt);
            sent.delete(m.request_id); trace.lastActivity=Date.now();
        });
    }));
    return trace;
}

export function summarizeModelDecisions(entries) {
    const models={};
    for(const e of entries){
        if(!e.result)continue;
        const m=models[e.provider]??={model:e.model,accepted:0,failed:0,inputTokens:0,outputTokens:0,queueMs:0,inferenceMs:0,cost:null};
        m.accepted += e.steps?.filter(step=>step.state==='success' && step.commandId !== undefined).length ?? 0;
        if(!e.result.ok || e.result.calls?.some(call=>call.invalid) || e.steps?.some(step=>step.state==='failed'))m.failed++;
        m.inputTokens+=e.result.inputTokens??0;m.outputTokens+=e.result.outputTokens??0;
        m.queueMs+=e.queuedMs;m.inferenceMs+=Math.max(0,e.elapsedMs-e.queuedMs);
    }
    return models;
}

export function recordedDecisionMetrics(host) {
    return host.evaluate(async()=>{
        const db=await new Promise((ok,fail)=>{const r=indexedDB.open('lycan-game-recordings');r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
        let entries;
        try {
            entries=await new Promise((ok,fail)=>{const r=db.transaction('decisions').objectStore('decisions').getAll();r.onsuccess=()=>ok(r.result);r.onerror=()=>fail(r.error);});
        } finally { db.close(); }
        const bySeat={};
        for(const e of entries){
            const seat=e.seat ?? JSON.parse(e.input).private.seat;
            const m=bySeat[seat]??={tasks:0,automatic:0,accepted:0,expired:0,invalid:0,invalidCalls:0,timedOut:0};
            if(e.kind==='automatic'){m.automatic+=e.steps.filter(step=>step.state==='success').length;continue;}
            m.tasks++;
            m.accepted += e.steps?.filter(step=>step.state==='success' && step.commandId !== undefined).length ?? 0;
            if(e.expired)m.expired++;
            const invalidCalls=e.result?.calls?.filter(call=>call.invalid).length ?? 0;
            if(invalidCalls)m.invalid++;
            m.invalidCalls+=invalidCalls;
            if(!e.expired && e.result?.reason==='timeout')m.timedOut++;
        }
        return bySeat;
    });
}

// Inspect the fixture's deal only to select a scenario. Release the model workers only for an accepted deal.
export async function selectDeal(context,origin,server,trace,{spectate,sheriff,credentials,accept}) {
    for(let attempt=1;attempt<=32;attempt++){
        trace.roles.clear();
        const host=await hostedRoom(context,origin,server,'six_player_open',{spectate,sheriff});
        await holdDecisions(host);
        for(let n=spectate?0:1;n<6;n++){
            const {provider,key}=credentials(n);
            try { await addSeat(host,n,provider,key); } catch { throw new Error('Unable to prepare '+provider+' seat '+n); }
        }
        await button(host,'关闭侧栏').click();await button(host,'开始发牌').click();await host.locator('.live-phase').waitFor();
        for(let i=0;i<100 && trace.roles.size<6;i++)await new Promise(r=>setTimeout(r,30));
        if(trace.roles.size!==6)throw new Error('Did not receive six private snapshots for the fixture');
        if (!accept(trace.roles)){await host.close();continue;}
        await host.evaluate(() => window.releaseModelRequests());
        return host;
    }
    throw new Error('Fixture did not deal the requested wolf pairing in 32 free deals');
}

import assert from 'node:assert/strict';
import test from 'node:test';
import * as ui from '../src/ui/catalog.ts';
import { actionResult, holdsPendingBatch } from '../src/ai/action-result.ts';
import { roles, skills } from '../src/data/catalog.ts';
import {EventEmitter} from 'node:events';
import {finishBoard,watchRoom,mockMove,summarizeModelDecisions} from './hosted-room.mjs';
import {verifyElection} from './election-evidence.mjs';
import {exhausted, canDispatch, LISTEN_COOLDOWN_MS, requestPurpose} from '../src/ai/budget.ts';
import {listeningDelay, observeListening, restoreListening} from '../src/ai/listening.ts';
import {advanceBatch, batchOutcome, executeBatch, startBatch} from '../src/ai/batch.ts';
import {checkpoint, ownsSavedWrite, recoverProgress, restoreMemory, restoreWindow} from '../src/ai/decision-recovery.ts';
import {correctDecision, mergeFeedback, roundOutcome} from '../src/ai/decision-feedback.ts';
import {GameMemory, WindowState} from '../src/ai/seat-state.ts';
import {editNotebook, emptyNotebook, noteReceipt, remainingNoteBatches} from '../src/storage/notebook.ts';
import {parseToolInput, toolInput} from '../src/ai/tool-input.ts';
import {toolPolicy} from '../src/ai/tool-policy.ts';
import {decide} from '../src/ai/model.ts';
import {refreshMoveDeadlines,requestMove} from '../src/ai/scheduler.ts';
import { actionsFor, moveArgs } from '../src/ai/action-adapter.ts';
import { automaticMove } from '../src/ai/automatic-move.ts';
import { decisionBasis, evidenceWaters, historyAtDecision, observation, recallPage, relevantChat } from '../src/ai/turn.ts';
import {campaignEvidence,Recordings} from '../src/storage/recordings.ts';

function player(actions=[]){
    return {room:{running:true,game_id:'7',window_id:'8',current_game:{window_id:'8',phase:'collaboration',day:1,night:2,
        participants:[{seat:3,display_name:'三号',alive:true}],configuration:{deck:{},rules:{victory:'eliminate_group',public_ballots:false}},candidates:[]},
        last_result:{cards:[{seat:3,role:'hidden-next'}]}},self:{user_id:'22',private_stream_id:'10',actions,chat:{collaboration:'write'},
        current_game:{seat:2,role:'seer',dealt_role:'seer',faction:1,known_wolves:[],skills:[],submitted:[],knowledge:[]}}};
}
const inspect=(p,rows=[],query='',previous={})=>JSON.parse(observation({pair:p,actions:actionsFor(p),rows,gap:false,remaining:20000,recall:query,feedback:'',previous}));
const decision=id=>({action:'decision',decision_id:id,choices:['accept','reject'],candidates:[3],min_targets:1,max_targets:1});
const chat=id=>({action:'game_chat',channel:'collaboration',decision_id:id});
const ballotCall={id:'ballot',index:0,tool:'vote',args:{target:3}};

test('live report counts each failed model round once and keeps accepted steps in mixed batches',()=>{
    const entry={provider:'deepseek',model:'offline',queuedMs:1,elapsedMs:3};
    const accepted={state:'success',commandId:'accepted',detail:'译文'};
    const invalid={...ballotCall,invalid:true,error:'invalid target'};
    const models=summarizeModelDecisions([
        {...entry,result:{ok:true,calls:[ballotCall,invalid,invalid]},steps:[accepted,{state:'failed'},{state:'skipped'}]},
        {...entry,result:{ok:true,calls:[invalid]},steps:[{state:'skipped'}]},
        {...entry,result:{ok:false}},
        {...entry,result:{ok:true,calls:[ballotCall]},steps:[{state:'failed',detail:'invalid_target'}]},
        {...entry,result:{ok:true,calls:[ballotCall]},steps:[accepted]},
        {...entry,kind:'automatic',steps:[accepted]},
    ]);
    assert.equal(models.deepseek.failed,4);
    assert.equal(models.deepseek.accepted,2);
});

test('automatic turns resolve remaining obligations using current permissions and legal targets',()=>{
    const p=player(), board=p.room.current_game;
    const use=(phase,actions)=>{
        board.phase=phase;p.self.actions=actions;
        return automaticMove(p,actionsFor(p));
    };
    const withdraw={action:'sheriff_candidacy',standing:[false]}, end={action:'end_speech'};
    assert.deepEqual(use('sheriff_signup',[{...withdraw,standing:[true,false]}]).args,{standing:false});
    for(const phase of ['sheriff_speech','tie_speech','last_words','day_speech']){
        assert.equal(use(phase,[withdraw,end]).action,end);
        assert.equal(use(phase,[withdraw]),undefined);
    }
    for(const phase of ['sheriff_vote','exile_vote','tie_vote'])
        assert.deepEqual(use(phase,[{action:'vote',candidates:[3,null]}]).args,{target:null});
    const pass={action:'pass'}, skill={action:'use_skill',skill_instance_id:'61',min_targets:1,max_targets:1,candidates:[2,3]};
    assert.equal(use('night_actions',[{...skill,skill:'wolf_attack'},pass]).action,pass);
    for(const name of ['dream','choose_idol']){
        const required={...skill,skill:name};
        assert.ok(required.candidates.includes(use('night_actions',[required]).args.targets[0]));
        p.self.actions=[{...required,candidates:[1]}];
        assert.equal(automaticMove(p,[required])?.args.targets[0],undefined);
        assert.deepEqual(automaticMove(p,actionsFor(p)).args,{targets:[1]});
    }
    const invites=[decision('21'),decision('22')];
    for(const id of ['21','22']){
        const reply=use('collaboration',invites);
        assert.equal(reply.action.decision_id,id);
        assert.deepEqual(reply.args,{choice:'reject',targets:[]});
        invites.shift();
    }
    assert.deepEqual(use('speech_order',[{...decision('9'),min_targets:0,choices:['clockwise','counterclockwise']}]).args,{choice:'clockwise',targets:[]});
    assert.equal(use('sheriff_speech',[chat('21'),{...skill,skill:'self_destruct'}]),undefined);
});

test('seat recall pages independent streams, labels observable windows and preserves election boundaries',()=>{
    const p=player(), board=p.room.current_game;
    board.participants[0].user_id='30';
    const publicRow=event=>({stream:'public',event});
    const rows=Array.from({length:105},(_,i)=>publicRow({event:'chat',channel:'game',seat:3,text:'发言'+i,seq:String(i+1)}));
    rows.push(...rows.slice(0,29).map(row=>({stream:'private',event:{...row.event,channel:'faction'}})));
    const framesForPage=Array.from({length:38},(_,i)=>({version:String(i+1),window:'8'}));
    let cursor;
    const seen=new Set();
    do {
        const page=recallPage(rows,'3号',cursor,framesForPage);
        assert.ok(page.entries.length+page.snapshots.length<=24);
        for(const {source,event} of page.entries) {
            const id=source+event.seq;assert.ok(!seen.has(id));seen.add(id);
        }
        for(const frame of page.snapshots) {
            const id='snapshot'+frame.version;assert.ok(!seen.has(id));seen.add(id);
        }
        cursor=page.next;
    } while(cursor);
    assert.equal(seen.size,172);
    const firstKeyword=recallPage(rows,'发言');
    const olderKeyword=recallPage(rows,'发言',firstKeyword.next);
    assert.equal(olderKeyword.entries.length,24);
    assert.ok(olderKeyword.entries.every(r=>BigInt(r.event.seq)<BigInt(firstKeyword.next[r.source])));
    const events=[{seq:'22',event:'death',seat:1},{seq:'23',event:'window_opened',window_id:'8'},
        {seq:'24',event:'card_revealed',seat:3,role:'bear'},{seq:'26',event:'death',seat:0}].map(publicRow);
    assert.deepEqual(inspect(p,events,'窗口8').recalled.map(r=>r.event.seq),['23','24']);
    assert.equal(inspect(p,events,'public#26').recalled[0].event.observed_window,null);
    assert.equal(inspect(p,events,'public#22').recalled[0].event.observed_window,null);
    assert.equal(inspect(p,events).roster[0].user_id,'30');
    const joined=publicRow({seq:'27',event:'member_joined',user_id:'90'});
    const transferred=publicRow({seq:'28',event:'host_changed',user_id:'30'});
    assert.equal(inspect(p,[joined,transferred],'3号').recalled[0].event.user_id,'30');
    assert.equal(decisionBasis(p,events),decisionBasis(p,[...events,joined]));
    assert.notEqual(decisionBasis(p,events),decisionBasis(p,[...events,publicRow({seq:'27',event:'member_left',user_id:'30'})]));
    const frames=[['5','10',[1,2,3]],['5','11',[1,3]],['16','12',[4]]]
        .map(([window,version,candidates])=>({window,version,candidates,phase:'sheriff_signup'}));
    const changes=campaignEvidence(frames);
    assert.deepEqual(changes.map(r=>[r.signupWindow,r.added,r.removed]),[['5',undefined,undefined],['5',[],[2]],['16',undefined,undefined]]);
});

test('snapshot lookup reports an archive gap and returns the seat’s in-memory evidence up to its decision',async()=>{
    const p=player(); p.room.version='9';
    const archive=new Recordings('ws://local','mock-registration','22','1');
    const frames=[{version:'8',window:'8',phase:'sheriff_speech',night:1,candidates:[3]},
        {version:'10',window:'8',phase:'sheriff_speech',night:1,candidates:[]}];
    const lookup=await archive.evidence(p,frames,'8');
    assert.equal(lookup.gap,true);
    assert.deepEqual(lookup.frames,[frames[0]]);
});

function mockDecisionRequest(t, onRequest) {
    let delivered;
    t.mock.method(globalThis,'fetch',async (_url,init)=>{
        const body=JSON.parse(init.body);
        onRequest?.(body);
        const {content}=body.messages.find(m=>m.role==='user');
        delivered=JSON.parse(Array.isArray(content) ? content[0].text : content);
        const move=mockMove(delivered);
        return Response.json({id:'mock',model:body.model,created:1,choices:[{index:0,finish_reason:'tool_calls',
            message:{role:'assistant',content:null,tool_calls:[{id:'one',type:'function',function:{name:move.tool,arguments:JSON.stringify(move.args)}}]}}]});
    });
    return async (p,rows=[],gap=false,query='',{provider='deepseek',localActions=[],notes=[],feedback,page}={})=>{
        const options=[...actionsFor(p),...localActions];
        const result=await decide({provider,model:'mock',apiKey:'offline-test',reasoningEffort:'off',kind:'decision',timeoutMs:5000,
            observation:observation({pair:p,actions:options,rows,gap,remaining:20000,recall:query,feedback,notes,page})});
        assert.equal(result.ok,true,result.detail);
        return delivered;
    };
}

test('the shared task focuses on the current action and keeps invitations separate',async t=>{
    const request=mockDecisionRequest(t), p=player([decision('1'),decision('2')]);
    const invites=await request(p);
    assert.equal(invites.task,'根据本席掌握的信息，完成当前行动。如有邀请，按 decision_id 分别答复。');
    assert.deepEqual(invites.options.map(a=>a.decision_id),['1','2']);
    p.room.current_game.phase='exile_vote';
    p.self.actions=[{action:'vote',candidates:[3,null]}];
    const ballot=await request(p);
    assert.equal(ballot.task,invites.task);
});

test('the model receives each recall page once, including snapshots, retries and restored cursors',async t=>{
    const request=mockDecisionRequest(t), p=player([decision('1')]);
    const rows=Array.from({length:30},(_,i)=>({stream:'public',event:{event:'chat',window_id:'8',seq:String(i+1),text:'原话'+i}}));
    const frames=[{window:'8',version:'17',candidates:[1,3]}];
    const query='窗口8', page={query,gap:true,...recallPage(rows,query,undefined,frames)};
    const step=value=>({tool:'recall',state:'success',value});
    const feedback={window:'8',steps:[step({query:'警选',gap:false,...recallPage(rows,'警选',undefined,frames)}),
        step(page),{tool:'append_note',state:'success'}]};
    for(const receipt of [feedback,{...JSON.parse(JSON.stringify(feedback)),detail:'请求超时'}]){
        const view=await request(p,[],true,query,{feedback:receipt,page});
        assert.equal('recalled' in view,false);
        assert.equal('recalledSnapshots' in view,false);
        assert.deepEqual(view.feedback,JSON.parse(JSON.stringify(receipt)));
        assert.deepEqual(view.recallPage,{query,hasEarlier:true,nextBefore:page.next});
        assert.equal(view.historyGap,true);
    }
    const automatic={window:'8',automatic:true,steps:[{tool:'pass',state:'success'}],modelBeforeAutomatic:feedback};
    const afterPass=await request(p,[],true,query,{feedback:automatic,page});
    assert.deepEqual(afterPass.feedback,JSON.parse(JSON.stringify(automatic)));
    assert.equal('recalled' in afterPass,false);
    assert.equal('recalledSnapshots' in afterPass,false);
    assert.deepEqual(afterPass.recallPage.nextBefore,page.next);
    const older={query,gap:true,...recallPage(rows,query,page.next,frames)};
    const otherFrames={...page,snapshots:[{...frames[0],version:'16'}]};
    for(const steps of [[{tool:'append_note',state:'success'}],[step(older)],[step(otherFrames)],[{...step(page),state:'failed'}]]){
        const view=await request(p,[],true,query,{feedback:{window:'8',steps},page});
        assert.deepEqual(view.recalled,page.entries);
        assert.deepEqual(view.recalledSnapshots,page.snapshots);
        assert.deepEqual(view.recallPage.nextBefore,page.next);
    }
});

test('automatic fallback and next-window retries deliver the previous recall batch only once',async t=>{
    const request=mockDecisionRequest(t), p=player([decision('1')]);
    const query='窗口7', rows=[{stream:'public',event:{event:'chat',window_id:'7',seq:'1',text:'只出现一次的原话'}}];
    const page={query,gap:false,...recallPage(rows,query,undefined,[{window:'7',version:'13'}])};
    const steps=[{tool:'recall',state:'success',value:page},{tool:'append_note',state:'success'}];
    const before={window:'7',steps,detail:'厂商请求失败'};
    const automatic={window:'7',steps,automatic:true,detail:'本席保持沉默',modelBeforeAutomatic:before};
    const retry=JSON.parse(JSON.stringify({window:'8',detail:'请求超时',previousBatch:automatic}));
    for(const feedback of [automatic,retry]){
        const original=structuredClone(feedback);
        const view=await request(p,[],false,'',{feedback});
        const receipt=view.feedback.previousBatch ?? view.feedback;
        assert.deepEqual(receipt.steps,JSON.parse(JSON.stringify(steps)));
        assert.equal(receipt.modelBeforeAutomatic.detail,before.detail);
        assert.equal(JSON.stringify(view).split(rows[0].event.text).length-1,1);
        assert.equal(JSON.stringify(view).split('"version":"13"').length-1,1);
        assert.deepEqual(feedback,original,'prompt compaction must not change saved feedback');
    }
});

test('every seat receives the configured election explosion rule from the match snapshot',async t=>{
    const request=mockDecisionRequest(t);
    const p=player([decision('1')]), board=p.room.current_game;
    board.configuration.rules.sheriff=true;
    const single=/第一次有效普通自爆即吞警徽/, double=/推迟到次日，累计第二次吞警徽/;
    for (const [mode,count,expected] of [['single',12,single],['double',11,double]]) {
        board.configuration.rules.sheriff_badge_explosion=mode;
        board.participants=Array.from({length:count},(_,seat)=>({seat,alive:seat!==0}));
        for (const [role,faction] of [['seer',1],['werewolf',2]]) {
            Object.assign(p.self.current_game,{role,faction});
            const {electionRule}=await request(p);
            assert.doesNotMatch(electionRule,mode === 'single' ? double : single);
            assert.match(electionRule,/警上和警选 PK/);
            assert.match(electionRule,expected);
            assert.match(electionRule,/有效自爆带人立即吞警徽/);
        }
    }
    board.configuration.rules.sheriff=false;
    assert.match((await request(p)).electionRule,/未启用警长/);
});

test('ordinary wolf explosions need a concrete benefit, while a hidden wolf can choose a targeted explosion', async t => {
    const request = mockDecisionRequest(t);
    const ordinary = {action:'use_skill', skill:'self_destruct', skill_instance_id:'3', candidates:[]};
    const carry = {action:'use_skill', skill:'self_destruct_attack', skill_instance_id:'19', candidates:[1,3]};
    const p = player([ordinary]);
    Object.assign(p.room.current_game, {phase:'day_speech', speaker:1, speech:{current:1, order:[1,3,2], index:0, next:3}});
    for (const role of ['werewolf','wolf_king','red_moon_apostle','white_wolf_king']) {
        Object.assign(p.self.current_game, {role, dealt_role:role, faction:2});
        if (role === 'white_wolf_king') p.self.actions = [ordinary,carry];
        const view = await request(p);
        const reminder = view.options.find(a => a.skill === ordinary.skill).task;
        assert.match(reminder, /默认保留普通自爆.*具体证据.*狼队/);
        assert.match(reminder, /身份已暴露.*立即打断.*归票/);
        assert.match(reminder, /一般质疑.*单爆吞徽.*继续正常行动/);
        if (role === 'white_wolf_king') {
            const option = view.options.find(a => a.skill === carry.skill);
            assert.deepEqual(option.candidates, carry.candidates);
            assert.match(option.task, /关键目标.*身份仍隐藏.*自爆带人.*targets/);
        }
    }
});

test('first-day wolf prompts give the speaker a handoff and a listening wolf a wait action', async t => {
    let wire;
    const request=mockDecisionRequest(t,body=>wire=body);
    const ordinary={action:'use_skill',skill:'self_destruct',skill_instance_id:'22'};
    const handoff={action:'end_speech'}, speak={action:'game_chat',channel:'game'};
    const withdraw={action:'sheriff_candidacy',standing:[false]};
    const p=player([ordinary,handoff,withdraw]), board=p.room.current_game;
    Object.assign(p.self.current_game,{seat:5,role:'werewolf',faction:2});
    Object.assign(board,{phase:'sheriff_speech',speaker:5,speech:{current:5,order:[5,8,3,4],index:0,next:8}});
    Object.assign(board.configuration.rules,{sheriff:true,sheriff_badge_explosion:'single'});
    const statement=seat=>({stream:'public',event:{event:'chat',seq:'1',window_id:'8',channel:'game',seat,text:'我是预言家。'}});

    const notes=[{id:1,text:'暂不自爆，保留打断权。'}];
    const spoken=await request(p,[statement(5)],false,'',{provider:'qwen',notes});
    assert.match(spoken.task,/直接调用 end_speak/);
    assert.doesNotMatch(spoken.task,/调用 speak 和 end_speak/);
    assert.deepEqual(spoken.notes,notes);
    assert.match(wire.tools.find(t=>t.function.name==='use_skill_22').function.description,/没有新证据，维持原决定/);

    p.self.actions=[ordinary,withdraw];
    p.self.current_game.seat=1;
    const listener=await request(p,[statement(3)],false,'',{provider:'xiaomi',localActions:[{action:'wait'}]});
    assert.match(listener.task,/5 号发言.*旁听.*wait/);
    const system=wire.messages.find(m=>m.role==='system').content;
    assert.match(system,/同一回复中，recall、append_note、update_note、delete_note、speak、faction_chat、collaboration_chat_\* 和 wait 可重复调用/);
    assert.match(system,/不同工具可同批混用，前端会自动排序执行/);
    assert.doesNotMatch(wire.messages.find(m=>m.role==='system').content+listener.task,/end_speak/);
    assert.ok(wire.tools.some(t=>t.function.name==='wait'));
    assert.match(wire.tools.find(t=>t.function.name==='use_skill_22').function.description,/有人跳预言家.*继续正常行动/);

    p.self.current_game.seat=5;
    p.self.actions=[ordinary,speak,handoff,withdraw];
    p.self.chat.game='write';
    assert.match((await request(p)).task,/同一回复中调用 speak 和 end_speak.*退水或技能也可同批/);

    // The first speaker has not said anything between the listener's note and its follow-up.
    Object.assign(board,{phase:'day_speech',night:1,speaker:9,speech:{current:9,order:[9,5],index:0,next:5}});
    board.configuration.rules.sheriff=false;
    p.self.actions=[ordinary];
    p.self.chat={};
    for (const notebook of [[],notes]) {
        const view=await request(p,[],false,'',{provider:'qwen',localActions:[{action:'wait'}],notes:notebook});
        assert.deepEqual(view.notes,notebook);
        assert.match(view.task,/9 号发言.*旁听.*wait/);
        assert.deepEqual(wire.tools.map(t=>t.function.name),['use_skill_22','wait']);
        const skill=wire.tools[0].function.description;
        assert.match(skill,/首日.*没人公开发言.*没有具体威胁.*旁听.*wait.*正常发言并交棒/);
        assert.match(skill,/笔记.*猜想.*工具再次出现.*不算新证据/);
    }
});

test('wolf tactics in a model request match the public deck, badge rule and current faction', async t => {
    const request = mockDecisionRequest(t);
    const p = player([{action:'game_chat',channel:'game'}]);
    p.self.chat = {game:'write'};
    Object.assign(p.room.current_game, {phase:'day_speech', speaker:2, speech:{current:2, index:0, order:[2,3], next:3}});
    Object.assign(p.self.current_game, {role:'awakened_lonely_maiden', dealt_role:'awakened_lonely_maiden', faction:2});
    const {configuration} = p.room.current_game;
    for (const [seer, awakened, sheriff] of [[1,0,true],[0,1,true],[1,1,false],[0,0,true]]) {
        configuration.deck = {seer, awakened_seer:awakened, mirror_maiden:1};
        configuration.rules.sheriff = sheriff;
        const view = await request(p);
        const tactics = view.wolfTactics.join(' ');
        assert.match(tactics, /冲锋.*发言.*投票/);
        assert.match(tactics, /潜水.*简短交代/);
        assert.match(tactics, /倒钩.*好人.*投他出局/);
        assert.equal(tactics.includes('真预言家'), Boolean(seer || awakened));
        assert.equal(tactics.includes('悍跳'), Boolean(seer || awakened));
        assert.equal(/冒充普通预言家.*一席.*金水或查杀/.test(tactics), Boolean(seer));
        assert.equal(/冒充觉醒预言家.*同验的两席.*这组是否含狼/.test(tactics), Boolean(awakened));
        assert.equal(/警徽流.*下一夜准备验谁.*警徽交给谁/.test(tactics), Boolean(sheriff && (seer || awakened)));
        assert.match(view.options[0].task, /夜里已有分工.*对外声称的身份/);
    }
    p.self.current_game.faction = 1;
    const good = await request(p);
    assert.doesNotMatch(JSON.stringify(good), /wolfTactics|悍跳|冲锋|倒钩|夜里已有分工/);
});

test('wolf last words protect private plans while faction chat and public quotes remain available',async t=>{
    let wire;
    const request=mockDecisionRequest(t,body=>wire=body);
    const faction={action:'game_chat',channel:'faction'}, speak={action:'game_chat',channel:'game'};
    const wolf=player([faction]), board=wolf.room.current_game;
    Object.assign(wolf.self.current_game,{seat:5,role:'werewolf',dealt_role:'werewolf',faction:2,known_wolves:[4,6]});
    wolf.room.window_id='3';
    Object.assign(board,{phase:'night_actions',window_id:'3',night_step:'wolves',night:1,day:0});
    wolf.self.chat={faction:'write'};
    const night={stream:'private',event:{event:'chat',seq:'1',window_id:'3',channel:'faction',seat:6,text:'今晚刀0号，我明天悍跳。'}};
    await request(wolf,[night],false,'',{provider:'qwen'});
    const description=name=>wire.tools.find(t=>t.function.name===name).function.description;
    assert.match(description('faction_chat'),/互认队友夜聊.*刀口.*分工/);
    assert.doesNotMatch(description('faction_chat'),/仍须保密/);

    const reveal={stream:'public',event:{event:'card_revealed',seq:'8',seat:5,role:'werewolf'}};
    const notes=[{id:1,text:'同伴4、6号，首刀0号，6号准备悍跳。'}];
    wolf.room.window_id='8';
    Object.assign(board,{phase:'last_words',window_id:'8',night_step:null,day:1,speaker:5,speech:{current:5,order:[5],index:0,next:null}});
    board.participants.push({seat:5,alive:false,role:'werewolf'});
    wolf.self.actions=[speak,{action:'end_speech'}];
    wolf.self.chat={game:'write'};
    const last=await request(wolf,[night,reveal],false,'',{provider:'qwen',notes});
    assert.deepEqual(last.notes,notes);
    assert.deepEqual(last.private.known_wolves,[4,6]);
    assert.equal(last.history.find(h=>h.source==='private').recent[0].text,night.event.text);
    const speech=description('speak');
    assert.match(speech,/遗言.*自爆、翻牌或出局.*帮狼队取胜/);
    assert.match(speech,/承认自己已公开的身份.*队友身份、未公开的刀口、夜聊和分工仍须保密/);
    assert.match(speech,/公开发言和票型.*反踩.*诈唬.*引用或质疑.*公开说过的话/);
    assert.doesNotMatch(speech,/有意暴露狼身份时才披露/);

    const good=player([speak]);
    good.self.chat={game:'write'};
    good.room.window_id='15';
    Object.assign(good.room.current_game,{phase:'day_speech',window_id:'15',day:2,speaker:2,speech:{current:2,order:[2,4],index:0,next:4}});
    const claim={stream:'public',event:{event:'chat',seq:'11',window_id:'8',channel:'game',seat:5,text:'我怀疑4号。'}};
    const goodView=await request(good,[reveal,claim]);
    assert.equal(goodView.history.find(h=>h.source==='public').recent.at(-1).text,claim.event.text);
    assert.match(wire.messages.find(m=>m.role==='system').content,/引用他人发言时，说清座号/);
    assert.doesNotMatch(description('speak'),/帮狼队取胜|仍须保密/);
});

test('crow prompt separates private curse selections from public anonymous bonus votes',async t=>{
    const request=mockDecisionRequest(t), p=player([decision('1')]);
    const bonus={event:'crow_votes_added',window_id:'7',seq:'1',round:1,target:3,extra_votes:2};
    const selection={event:'knowledge',kind:'skill_choice',seq:'1',skill:'crow_curse',targets:[2]};
    Object.assign(p.self.current_game,{role:'crow',dealt_role:'crow',skills:[{skill:'crow_curse',previous_targets:[2]}]});
    const own=await request(p,[{stream:'public',event:bonus},{stream:'private',event:selection}]);
    assert.equal(own.private.skills[0].rule,skills.crow_curse.effect);
    assert.match(own.private.skills[0].rule,/不能连续两晚选同一人/);
    assert.deepEqual(own.history[1].recent[0].targets,[2]);
    Object.assign(p.self.current_game,{role:'seer',dealt_role:'seer',skills:[]});
    const other=await request(p,[{stream:'public',event:bonus}]);
    assert.deepEqual(other.history[0].recent,[bonus]);
    assert.deepEqual(other.history[1].recent,[]);
});

test('the model can recall anonymous merchant receipts before and after spending legacy gifts',async t=>{
    const request=mockDecisionRequest(t);
    const gifts=['inspect_alignment','protect','poison','poison'].map((skill,i)=>({
        skill,skill_instance_id:String(18+16*i),source:{origin:'granted',seat:i},
    }));
    const p=player(gifts.map(gift=>({action:'use_skill',...gift}))), hand=p.self.current_game;
    const receipts=gifts.map(({skill,skill_instance_id})=>({kind:'skill_received',skill,skill_instance_id,day:0,night:1,window_id:'7'}));
    hand.skills=gifts.map(gift=>({...gift,remaining:1}));
    hand.knowledge=receipts;
    const rows=receipts.map((receipt,i)=>({stream:'private',event:{event:'knowledge',seq:String(i+1),...receipt}}));
    const sealed={origin:'granted'};
    const before=await request(p,rows,false,'受赠');
    assert.deepEqual(before.recalled.map(row=>row.event),rows.map(row=>row.event));
    assert.deepEqual(before.private.knowledge,receipts);
    assert.deepEqual(before.private.skills.map(skill=>skill.source),gifts.map(()=>sealed));
    assert.deepEqual(before.options.map(action=>action.source),gifts.map(()=>sealed));
    assert.deepEqual(before.history[0].recent,[]);

    const used={kind:'skill_choice',...gifts[2],window_id:'8',targets:[6]};
    hand.skills[2].remaining=0;
    hand.submitted=[{action:'use_skill',...gifts[2],targets:[6]}];
    hand.knowledge=[...receipts,used];
    rows.push({stream:'private',event:{event:'knowledge',seq:'5',...used}});
    const after=await request(p,rows,false,'毒药');
    assert.deepEqual(after.recalled.map(row=>row.event.skill_instance_id),gifts.slice(2).map(gift=>gift.skill_instance_id));
    assert.deepEqual(after.private.submitted[0].source,sealed);
    assert.deepEqual(after.private.knowledge.at(-1).source,sealed);
    assert.deepEqual(after.history[1].recent.at(-1).source,sealed);
    assert.deepEqual((await request(p,rows,false,'窗口7')).recalled,before.recalled);
    assert.deepEqual((await request(p,rows,false,'private#5')).recalled[0].event.source,sealed);
    assert.equal(used.source.seat,2);
    hand.skills=[{skill:'protect',source:{origin:'borrowed',seat:0}},{skill:'shoot',source:{origin:'granted',seat:1}}];
    assert.deepEqual((await request(p)).private.skills.map(s=>s.source),hand.skills.map(s=>s.source));
});

test('awakened maiden prompts follow the private hand through inheritance',async t=>{
    const request=mockDecisionRequest(t);
    const p=player([decision('1')]), hand=p.self.current_game;
    Object.assign(hand,{role:'awakened_lonely_maiden',dealt_role:'awakened_lonely_maiden',idol:0,faction:1});
    for (const [faction,observed,goal] of [[1,'seer','消灭全部狼人'],[2,'hidden_wolf','消灭开局存在的'],[3,'cursed_fox','保持存活']]) {
        Object.assign(hand,{faction,observed_role:observed,skills:[]});
        const result=await request(p);
        assert.ok(result.objective.includes(goal));
        assert.equal(result.private.observed_role,observed);
        assert.equal(result.private.dealt_role,'awakened_lonely_maiden');
    }
});

test('public speech requests follow the latest speaking order and prompt only the closing sheriff to nominate a seat',async t=>{
    const request=mockDecisionRequest(t);
    const p=player([{action:'game_chat',channel:'game'},{action:'end_speech'}]);
    const board=p.room.current_game;
    p.self.chat={game:'write'};
    p.self.current_game.seat=0;
    Object.assign(board,{phase:'day_speech',speaker:0,sheriff:0});
    async function speechTask(order, rows=[], gap=false) {
        const index=order.indexOf(0);
        board.speech={order,index,current:0,next:order[index+1] ?? null};
        const delivered=await request(p,rows,gap);
        assert.doesNotMatch(delivered.options.find(o=>o.action==='end_speech').task,/归票/);
        return delivered.options.find(o=>o.channel==='game').task;
    }
    const opening=(seq,window,seat)=>({stream:'public',event:{event:'window_opened',seq:String(seq),window_id:String(window),
        phase:board.phase,day:board.day,night:board.night,speaker:seat}});
    const say=(seq,window,seat,text)=>({stream:'public',event:{event:'chat',seq:String(seq),window_id:String(window),channel:'game',seat,text}});
    const rows=[opening(10,6,4),opening(11,7,1),say(12,7,1,'过'),opening(13,8,0)];
    const closing=await speechTask([4,1,0],rows);
    assert.ok(closing.startsWith('text 会原样送给频道里的玩家。建议用自己的话先说判断或提议，再从本局选一条关键依据，讲清它为什么支持你的看法。线索不足时，可以直接追问影响判断的疑点。省去寒暄和逐席复盘。'));
    assert.match(closing,/4 号 → 1 号 → 0 号。你是第 3 位，共 3 位。已空过：4 号。后续无人发言。/);
    assert.match(closing,/归票.*建议投给哪一席.*理由/);
    assert.match(await speechTask([4,1,0],rows.filter(row=>row.event.seq!=='12')),/已空过：4 号（记录不全）。后续无人发言/);
    assert.match(await speechTask([4,1,0],rows,true),/已空过：4 号（记录不全）。后续无人发言/);
    assert.match(await speechTask([4,1,0],[opening(3,2,4),opening(4,3,1),rows[3]]),/空过情况记录不全。后续无人发言/);
    assert.match(await speechTask([0,1]),/无人空过。后续可发言：1 号。/);
    Object.assign(p.self.current_game,{role:'werewolf',faction:2});
    const middle=await speechTask([4,1,0,2,3],rows);
    assert.match(middle,/已空过：4 号。后续可发言：2 号、3 号。全桌都听得到。考虑伪装和争取信任/);
    assert.doesNotMatch(middle,/归票/);
    // A future candidate withdraws while this seat is speaking, in the same election window.
    Object.assign(board,{phase:'sheriff_speech',sheriff:null,candidates:[4,0,1]});
    const campaign=[opening(20,7,4),say(21,7,4,'过'),opening(22,8,0)];
    const before=await speechTask([4,0,1],campaign);
    assert.match(before,/4 号 → 0 号 → 1 号。你是第 2 位，共 3 位。无人空过。后续可发言：1 号。/);
    board.candidates=[4,0];
    const after=await speechTask([4,0],campaign);
    assert.match(after,/4 号 → 0 号。你是第 2 位，共 2 位。无人空过。后续无人发言。/);
    assert.doesNotMatch(after,/1 号|归票/);
});

test('speech prompts join both parts of a turn interrupted by a duel and keep last words separate', async t => {
    const request = mockDecisionRequest(t);
    const p = player([{action:'game_chat',channel:'game'}]);
    const board = p.room.current_game;
    p.self.chat = {game:'write'};
    p.self.current_game.seat = 3;
    board.configuration.deck.knight = 1;
    const row = (seq,event) => ({stream:'public',event:{seq:String(seq),...event}});
    const open = (seq,id,phase,speaker=null) => row(seq,{event:'window_opened',window_id:String(id),
        day:board.day,night:board.night,phase,speaker});
    const say = (seq,id,seat) => row(seq,{event:'chat',channel:'game',window_id:String(id),seat,text:'我的判断。'});
    async function task(phase,id,order,rows) {
        const index = order.indexOf(3);
        Object.assign(board,{phase,window_id:String(id),speaker:3,speech:{current:3,index,order,next:order[index+1] ?? null}});
        return (await request(p,rows)).options.find(option => option.channel === 'game').task;
    }
    for (const phase of ['day_speech','tie_speech']) {
        board.vote = phase === 'tie_speech' ? {kind:'exile',round:1,candidates:[4,1,3]} : null;
        const rows = [open(1,14,phase,2), say(2,14,2), open(3,15,phase === 'tie_speech' ? 'exile_vote' : 'speech_order'),
            open(4,16,phase,4), open(5,17,phase,1), say(6,17,1),
            row(7,{event:'public_skill_used',skill:'duel',window_id:'17',actor:2,targets:[1]}),
            open(8,18,'last_words',2), say(9,18,2), open(10,19,phase,1), open(11,20,phase,3)];
        const resumed = await task(phase,20,[1,3],rows);
        assert.match(resumed,/本轮发言顺序为 4 号 → 1 号 → 3 号。你是第 3 位，共 3 位。已空过：4 号。/);
        const silent = rows.map(r => r.event.seq === '6' ? row(6,{event:'member_joined'}) : r);
        assert.match(await task(phase,20,[1,3],silent),/已空过：4 号、1 号。/);
        const truncated = await task(phase,20,[1,3],rows.slice(-2));
        assert.match(truncated,/当前可见发言顺序.*空过情况记录不全/);
        assert.doesNotMatch(truncated,/已空过|无人空过/);
    }
    board.sheriff = 3;
    const lastWords = await task('last_words',22,[3],[open(12,21,'last_words',4),open(13,22,'last_words',3)]);
    assert.match(lastWords,/轮到你留遗言/);
    assert.doesNotMatch(lastWords,/发言顺序|第 1 位|空过|后续|归票/);
});

test('speech requests include the public native skills of the active deck on every turn',async t=>{
    const request=mockDecisionRequest(t);
    const p=player([{action:'game_chat',channel:'game'}]);
    p.self.chat={game:'write'};
    const board=p.room.current_game;
    board.configuration.deck={seer:1,werewolf:2,wolf_king:1,villager:3,witch:0};
    const first=await request(p);
    const guide=first.deckGuide;
    assert.deepEqual(guide.roles.map(entry=>entry.role).sort(),['seer','villager','werewolf','wolf_king']);
    const wolfKing=guide.roles.find(entry=>entry.role==='wolf_king');
    assert.deepEqual(wolfKing,{role:'wolf_king',name:'狼王',summary:roles.wolf_king.summary,
        nativeSkills:['wolf_attack','self_destruct','shoot']});
    assert.deepEqual(guide.roles.find(entry=>entry.role==='villager').nativeSkills,[]);
    assert.deepEqual(guide.skills,{wolf_attack:skills.wolf_attack,self_destruct:skills.self_destruct,
        inspect_alignment:skills.inspect_alignment,shoot:skills.shoot});

    p.self.current_game.skills=[{skill:'poison',remaining:1,source:{origin:'granted'}}];
    board.window_id='9';
    const next=await request(p);
    assert.deepEqual(next.deckGuide,guide);
    assert.equal(next.private.skills[0].rule,skills.poison.effect);

    board.configuration.deck={villager:4,witch:1,werewolf:2};
    const custom=(await request(p)).deckGuide;
    assert.deepEqual(custom.roles.map(entry=>entry.role).sort(),['villager','werewolf','witch']);
    assert.deepEqual(custom.skills,{antidote:skills.antidote,poison:skills.poison,
        wolf_attack:skills.wolf_attack,self_destruct:skills.self_destruct});
});

test('personal prompt uses the current role guide and only the skills actually held',()=>{
    const p=player();
    for (const [role,guide] of Object.entries(roles)) {
        p.self.current_game.role=role;
        const input=inspect(p);
        assert.equal(input.roleRule,guide.summary);
        assert.ok(guide.play.length>0);
        assert.equal(input.referencePlay,guide.play);
    }
    p.self.current_game.role='seer';
    p.self.current_game.skills=[
        {skill:'protect',skill_instance_id:'18',source:{origin:'copied'},enhanced:true,remaining:null},
        {skill:'poison',skill_instance_id:'34',source:{origin:'granted'},remaining:1},
    ];
    const input=inspect(p);
    assert.match(input.referencePlay,/警徽流/);
    assert.match(input.referencePlay,/验谁.*验出好人.*验出狼.*警徽交给谁/);
    assert.deepEqual(input.private.skills.map(s=>s.rule),[skills.protect.effect,skills.poison.effect]);
    assert.deepEqual(input.private.skills.map(s=>s.remaining),[null,1]);
});

test('each key has 64 slots and a queued ballot sees its remaining request budget when a slot expires',async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    t.mock.method(performance,'now',()=>Date.now());
    const previous=Object.getOwnPropertyDescriptor(globalThis,'Worker');
    const started=new Map();
    class ModelWorker {
        postMessage(request){this.timeoutMs=request.timeoutMs;started.set(request.observation,this);}
        terminate(){this.stopped=true;}
    }
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:ModelWorker});
    const controller=new AbortController();
    t.after(()=>{
        controller.abort();
        if(previous)Object.defineProperty(globalThis,'Worker',previous);
        else delete globalThis.Worker;
    });
    const end=performance.now()+5000;
    let calibrated=end;
    const observed=new Map();
    const launch=(label,deadline,apiKey='shared-clock')=>requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey,reasoningEffort:'low'},
        deadline,controller.signal,remaining=>{observed.set(label,remaining);return label;},()=>{});
    const stale=launch('旧窗口',()=>calibrated);
    for(let i=1;i<64;i++)launch('同桌'+i,()=>end);
    assert.equal(started.size,64);
    const ballot=launch('等候投票',()=>end-4000);
    const other=launch('另一密钥',()=>end,'other-clock');
    assert.equal(started.size,65);
    started.get('另一密钥').onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await other).ok,true);
    assert.equal(started.has('等候投票'),false);
    calibrated=performance.now()+40;
    refreshMoveDeadlines();
    t.mock.timers.tick(40);
    await Promise.resolve();
    assert.equal(started.get('旧窗口').stopped,true,'the expired Worker must release its credential slot');
    assert.ok(started.has('等候投票'),'the queued ballot must start while it can still be submitted');
    assert.equal(observed.get('等候投票'),960);
    assert.equal(started.get('等候投票').timeoutMs,960);
    started.get('等候投票').onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await stale).reason,'timeout');
    assert.equal((await ballot).ok,true);
    for(const [available,budget] of [[180000,60000],[16000,16000],[9000,9000]]){
        const end=performance.now()+available;
        const primary=launch('发言',()=>end);
        assert.equal(observed.get('发言'),budget);
        assert.equal(started.get('发言').timeoutMs,budget);
        t.mock.timers.tick(budget);
        assert.equal((await primary).reason,'timeout');
        assert.equal(started.get('发言').stopped,true);
        if(available>budget){
            const recovery=launch('补发',()=>end);
            assert.equal(started.get('补发').timeoutMs,Math.min(60000,available-budget));
            assert.equal(observed.get('补发'),started.get('补发').timeoutMs);
            started.get('补发').onmessage({data:{ok:true,calls:[ballotCall]}});
            assert.equal((await recovery).ok,true);
        }
    }
});

test('listeners coalesce public speech across handoffs and restore only their own unspent cooldown',()=>{
    const p=player([{action:'sheriff_candidacy',standing:[false]}]), board=p.room.current_game;
    Object.assign(board,{phase:'sheriff_speech',speaker:0,candidates:[0,2,3]});
    const rows=[], observe=prior=>observeListening(p,rows,prior);
    const push=(event,live=true,stream='public')=>rows.push({stream,live,event:{seq:String(rows.length+1),window_id:p.room.window_id,...event}});
    const line={event:'chat',channel:'game',sender:'33',seat:3,text:'发言'};
    push(line,false);
    const first=observe();
    const opened=()=>push({event:'window_opened',phase:board.phase,day:board.day,night:board.night,speaker:board.speaker});
    opened();
    push({...line,sender:p.self.user_id,seat:2});
    push({...line,channel:'spectator'});
    push({...line,channel:'faction'},true,'private');
    board.candidates.reverse();
    const idle=observe(first);
    assert.equal(listeningDelay(idle,0),undefined);
    push(line);
    const ready=observe(idle);
    assert.equal(listeningDelay(ready,0),0);
    const paid={...ready,pending:false,lastSent:1000};
    assert.equal(listeningDelay(observe(paid),100000),undefined);
    push(line);
    const waiting=observe(paid);
    p.room.window_id=board.window_id='9';board.speaker=3;
    opened();
    push(line);
    const restored=restoreListening(JSON.parse(JSON.stringify(observe(waiting))));
    assert.equal(listeningDelay(restored,1000+LISTEN_COOLDOWN_MS-1),1);
    assert.equal(listeningDelay(restored,1000+LISTEN_COOLDOWN_MS),0);
    assert.equal(listeningDelay(restored,100000),0);
    assert.equal(listeningDelay(observe(),1000),0,'an independent listener can act immediately');
    assert.equal(restoreListening({...restored,through:'invalid'}),undefined);
    board.speaker=2;opened();
    assert.equal(observe(restored),undefined);
    board.speaker=3;p.room.window_id=board.window_id='11';opened();
    assert.equal(observe().pending,false,'old speeches do not wake a former speaker');
    assert.equal(observe(restored).pending,false,'an offline turn clears earlier evidence');
    push(line,false);
    assert.equal(listeningDelay(observe(restored),1001),0,'the first line after an offline turn bypasses the old cooldown');
    push(line);
    board.speaker=0;p.room.window_id=board.window_id='12';opened();
    assert.equal(observe().pending,true,'speech and handoff can first arrive together');
    board.phase='tie_speech';board.vote={kind:'sheriff',round:2,candidates:[0,2]};
    assert.equal(observe(restored).pending,false);
    board.phase='sheriff_vote';
    assert.equal(observe(restored),undefined);
});

test('a listener wakes on actual reveals, deaths, candidate and interrupt permission changes',()=>{
    const duel={action:'use_skill',skill:'duel',skill_instance_id:'1',candidates:[0,3],min_targets:1,max_targets:1};
    const p=player([duel]), board=p.room.current_game;
    p.room.public_seq='4';
    Object.assign(board,{phase:'day_speech',speaker:0});
    const initial=observeListening(p,[]);
    board.speaker=3;board.window_id=p.room.window_id='9';
    duel.candidates.reverse();duel.skill_instance_id='2';
    assert.equal(observeListening(p,[],initial).pending,false);
    for(const change of [
        ()=>board.participants[0].role='seer',
        ()=>board.participants[0].alive=false,
        ()=>duel.candidates.pop(),
        ()=>p.self.actions.push({action:'use_skill',skill:'self_destruct'}),
        ()=>p.self.actions.pop(),
        ()=>board.candidates.push(1),
        ()=>p.self.actions.push({action:'sheriff_candidacy',standing:[false]}),
    ]){
        const before=observeListening(p,[]);
        change();
        assert.equal(observeListening(p,[],before).pending,true);
    }
    const missed={stream:'public',live:false,event:{event:'chat',channel:'game',sender:'44',seat:0,seq:'5'}};
    assert.equal(observeListening(p,[missed],observeListening(p,[])).pending,true);
    board.phase='night_actions';
    assert.equal(observeListening(p,[missed],initial),undefined);
});

test('each dispatch purpose uses the same clock, failure and per-window limits',()=>{
    assert.equal(requestPurpose(0,0,false,false),'first');
    assert.equal(requestPurpose(1,0,false,false),'followup');
    assert.equal(requestPurpose(2,0,true,false),'reserved');
    assert.equal(requestPurpose(0,1,true,false),'correction');
    assert.equal(requestPurpose(2,1,true,false),'reserved');
    assert.equal(requestPurpose(2,1,false,false),'correction');
    assert.equal(requestPurpose(1,0,true,true),'replacement');
    for(const purpose of ['first','followup','reserved','correction','replacement']){
        const at=(count,failures,time)=>canDispatch({purpose,count,failures},time);
        assert.equal(at(9,2,8001),true);
        assert.equal(at(9,2,8000),['first','reserved'].includes(purpose));
        assert.equal(at(9,2,0),false);
        assert.equal(at(10,0,60000),false);
        assert.equal(at(0,3,60000),false);
        const listener={purpose,count:1,failures:0,listening:true};
        assert.equal(canDispatch(listener,7999),false);
        assert.equal(canDispatch(listener,8000),true);
        assert.equal(canDispatch(listener,8001),true);
        assert.equal(canDispatch({...listener,count:10},8000),false);
    }
});

test('the eight-second cutoff cancels unpaid retries and preserves an already dispatched reply',async t=>{
    t.mock.timers.enable({apis:['setTimeout','Date'],now:1000});
    t.mock.method(performance,'now',()=>Date.now());
    const original=Object.getOwnPropertyDescriptor(globalThis,'Worker'), workers=[];
    class ModelWorker {
        constructor(){workers.push(this);}
        postMessage(message){
            if(message.dispatch && !this.hold)this.sent=true;
            if(message.checkDispatch && this.hold)this.onmessage({data:{dispatchExpired:true}});
        }
        terminate(){this.stopped=true;}
    }
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:ModelWorker});
    const controller=new AbortController();
    t.after(()=>{
        controller.abort();
        if(original)Object.defineProperty(globalThis,'Worker',original);else delete globalThis.Worker;
    });
    const start=(remaining,onStart=()=>true,budget={count:1,failures:1,purpose:'correction'})=> {
        const end=performance.now()+remaining;
        return requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey:'clock',reasoningEffort:'off'},
            ()=>end,controller.signal,()=>'retry',onStart,budget);
    };
    assert.equal(await start(8000),null);
    assert.equal(workers.length,0);
    const paid=start(8001), unpaid=Array.from({length:64},()=>start(8001));
    assert.equal(workers.length,64);
    workers[0].onmessage({data:{ready:true}});
    workers[0].onmessage({data:{dispatched:true}});
    t.mock.timers.tick(1);
    workers[1].onmessage({data:{ready:true}});
    assert.deepEqual(await Promise.all(unpaid),Array(64).fill(null));
    assert.deepEqual(workers.filter(w=>w.sent),[workers[0]]);
    t.mock.timers.tick(100);
    assert.equal(workers[0].stopped,undefined);
    workers[0].onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await paid).ok,true);
    let count=9;
    const held=start(8001,()=>{count++;return ()=>count--;});
    const worker=workers.at(-1);
    worker.hold=true;
    worker.onmessage({data:{ready:true}});
    assert.equal(count,10);
    t.mock.timers.tick(1);
    assert.equal(await held,null);
    assert.equal(count,9);
    assert.equal(worker.sent,undefined);
    const listening={count:0,failures:0,purpose:'first',listening:true};
    assert.equal(await start(7999,undefined,listening),null);
    const onTime=start(8000,undefined,listening);
    const exact=workers.at(-1);
    exact.onmessage({data:{ready:true}});
    assert.equal(exact.sent,true);
    exact.onmessage({data:{dispatched:true}});
    exact.onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await onTime).ok,true);
    const late=start(8001,undefined,{...listening,purpose:'reserved'});
    const delayed=workers.at(-1);
    t.mock.timers.tick(2);
    assert.equal(await late,null);
    assert.equal(delayed.sent,undefined);
    // Fetch may already be running when a disconnect beats the Worker's confirmation to the page.
    const disconnect=new AbortController(), end=performance.now()+12000;
    const lostAck=requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey:'disconnect',reasoningEffort:'off'},
        ()=>end,disconnect.signal,()=>'last slot',()=>{count++;return ()=>count--;},{count,failures:0,purpose:'followup'});
    const inFlight=workers.at(-1);
    inFlight.onmessage({data:{ready:true}});
    assert.equal(inFlight.sent,true);
    disconnect.abort();
    assert.equal((await lostAck).ok,false);
    assert.equal(count,10);
    assert.equal(canDispatch({count,failures:0,purpose:'followup'},12000),false);
});

test('overlapping 429s preserve the longest cooldown for that credential while another seat can start',async t=>{
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,'Worker'), waiting=[];
    class ModelWorker {
        postMessage(request){if(request.dispatch)return; assert.equal(request.observation, '本席投票 '+request.timeoutMs); waiting.push(this);this.onmessage({data:{ready:true}});}
        terminate(){}
    }
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:ModelWorker});
    t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'Worker',descriptor);else delete globalThis.Worker;});
    const controller=new AbortController();
    t.after(()=>controller.abort());
    const end=performance.now()+2000;
    const launch=(key,deadline=()=>end,onStart=()=>{})=>requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey:key,reasoningEffort:'off'},
        deadline,controller.signal,remainingMs=>'本席投票 '+remainingMs,onStart);
    const long=launch('mock-shared'), short=launch('mock-shared');
    assert.equal(waiting.length,2);
    for (const [worker,ms] of [[waiting[0],500],[waiting[1],0]])
        worker.onmessage({data:{ok:false,detail:'限流或额度不足',status:429,retryAfterMs:ms}});
    await Promise.all([long,short]);
    const started=Promise.withResolvers();
    const early=performance.now()+50;
    const expired=launch('mock-shared',()=>early);
    let deadline=end;
    const shortened=launch('mock-shared',()=>deadline);
    const next=launch('mock-shared',undefined,started.resolve), other=launch('mock-other');
    deadline=performance.now();
    assert.equal(waiting.length,3);
    waiting[2].onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await other).ok,true);
    assert.deepEqual(await expired,{ok:false,reason:'timeout',detail:'排队超时'});
    assert.equal(waiting.length,3,'a queued job cannot spend a request during the longer cooldown');
    await started.promise;
    assert.equal((await shortened).reason,'timeout','a clock calibration can expire a queued call');
    assert.equal(waiting.length,4);
    waiting[3].onmessage({data:{ok:true,calls:[ballotCall]}});
    assert.equal((await next).ok,true,'a still-valid queued ballot gets its first real attempt after cooldown');
});

test('a seat can find an earlier claim verbatim and revise it against a later paired report without learning hidden ballots or future cards',()=>{
    const p=player();
    const text='我查验过 6 号。'+'我坚持这个判断。'.repeat(18);
    const rows=[{stream:'public',event:{event:'chat',channel:'game',seat:3,seq:'1',text,window_id:'2'}}];
    const before=inspect(p,rows);
    for(let i=2;i<=102;i++) rows.push({stream:'public',event:{event:'window_opened',window_id:String(i),seq:String(i)}});
    rows.push({stream:'public',event:{event:'chat',channel:'game',seat:3,text:'我从未查验过 6 号。',seq:'103',window_id:'8'}});
    const report={target:6,paired_target:4,contains_wolf:true,window_id:'7'};
    p.self.current_game.knowledge=[report];
    rows.push({stream:'private',event:{event:'knowledge',seq:'1',...report}});
    const now=inspect(p,rows,'3号',{public:'1'}), pub=now.history[0];
    assert.equal(before.history[0].recent[0].text,text);
    assert.equal(pub.newCount,102);assert.ok(pub.earlierCount>64 && !JSON.stringify(pub).includes(text));
    assert.deepEqual(now.recalled.map(r=>[r.source,r.event.seq,r.event.text]),[['public','1',text],['public','103','我从未查验过 6 号。']]);
    assert.deepEqual(now.private.knowledge,[report]);assert.equal(now.recalled[0].event.window_id,'2');
    assert.ok(!JSON.stringify(now).includes('hidden-next') && !JSON.stringify(now).includes('"votes"'));
    assert.deepEqual(evidenceWaters(rows),{public:'103',private:'1'});
    p.room.public_seq='102';p.self.private_seq='0';
    assert.deepEqual(historyAtDecision(p,rows,[...rows,{stream:'public',event:{seq:'104',event:'game_ended'}}]),rows);
    const live = [rows[101],rows[102],rows[103]];
    const incompleteArchive = [...rows.slice(0,102),{stream:'private',event:{seq:'2',event:'knowledge',target:0}}];
    assert.deepEqual(historyAtDecision(p,live,incompleteArchive),rows,'recall preserves live-only evidence and excludes future private reports');
    assert.equal(inspect(p,rows,'窗口2').recalled[0].event.text,text);
    assert.deepEqual(inspect(p,rows,'private#1').recalled.map(r=>r.event),[{event:'knowledge',seq:'1',...report}]);
    const choice={kind:'skill_choice',skill:'cooperative_poison',skill_instance_id:'17',source:{origin:'role'},targets:[6],helpers:[0],day:0,night:1,window_id:'7'};
    p.self.current_game.knowledge=[choice];
    const ownEvent={event:'knowledge',seq:'2',...choice};
    const history=inspect(p,[...rows,{stream:'private',event:ownEvent}],'0号');
    assert.deepEqual(history.private.knowledge,[choice]);
    assert.deepEqual(history.recalled,[{source:'private',event:ownEvent}]);
});

test('each stream includes 32 short older excerpts, 16 full recent events and verbatim recall',()=>{
    const p=player();
    const rows=[];
    for (const stream of ['public','private']) {
        const prefix=(stream==='public'?'公':'私').repeat(31)+'🐺';
        for (let i=1;i<=50;i++) rows.push({stream,event:{seq:String(i),event:'chat',
            channel:stream==='public'?'game':'faction',text:prefix+'原文'+i}});
    }
    const view=inspect(p,rows);
    for (const {source,earlier,earlierCount,recent} of view.history) {
        const events=rows.filter(r=>r.stream===source).map(r=>r.event);
        assert.equal(earlierCount,34);
        assert.deepEqual(earlier.map(e=>e.seq),events.slice(2,34).map(e=>e.seq));
        const excerpt=(source==='public'?'公':'私').repeat(31)+'🐺';
        assert.ok(earlier.every(e=>e.text===excerpt));
        assert.deepEqual(recent,events.slice(34));
        assert.ok(recent.every(e=>e.text===excerpt+'原文'+e.seq));
        for (const seq of ['1','3']) {
            assert.deepEqual(inspect(p,rows,source+'#'+seq).recalled,[{source,event:events[Number(seq)-1]}]);
            assert.equal(events[Number(seq)-1].text,excerpt+'原文'+seq);
        }
    }
});

test('independent invitations, faction changes and PK withdrawals use only the latest private permissions',()=>{
    const first=decision('31'),second=decision('32'),p=player([first,second,chat('31'),chat('32')]);
    const e={event:'chat',sender:'77',channel:'collaboration',decision_id:'31',seq:'8',text:'只给这个组'};
    const original=decisionBasis(p,[]);assert.ok(relevantChat(p,e));assert.notEqual(decisionBasis(p,[{stream:'private',event:e}]),original);
    p.self.actions=[second,chat('32')];
    const reply={choice:'accept',targets:[3]}, message={text:'同意'};
    assert.equal(moveArgs(p,first,reply),null);assert.equal(moveArgs(p,chat('31'),message),null);
    assert.deepEqual(moveArgs(p,second,reply),reply);assert.equal(relevantChat(p,e),false);
    const hand=p.self.current_game;
    hand.role='wolf_king';hand.faction=2;hand.known_wolves=[3];hand.mutual_wolves=[];
    const wolfChat={action:'game_chat',channel:'faction'};
    assert.ok(inspect(p).objective.includes('神职'));assert.ok(!actionsFor(p).some(a=>a.channel==='faction'));
    p.self.actions.push(wolfChat);p.self.chat.faction='write';assert.deepEqual(moveArgs(p,wolfChat,message),message);
    p.self.chat={game:'write'};assert.equal(moveArgs(p,wolfChat,message),null);
    hand.role='lonely_maiden';hand.faction=1;hand.idol=null;
    assert.ok(inspect(p).objective.includes('随好人阵营获胜'));
    hand.idol=0;assert.equal(inspect(p).objective,'个人胜负跟随崇拜对象');
    const withdraw={action:'sheriff_candidacy',standing:[false]};p.room.current_game.phase='tie_speech';p.room.current_game.vote={kind:'sheriff',round:1,candidates:[2,3]};
    p.self.actions=[withdraw,{action:'end_speech'}];
    for (const phase of ['sheriff_speech','tie_speech']) {
        p.room.current_game.phase=phase;
        const [leave,end]=inspect(p).options;
        assert.deepEqual(leave.standing,[false]);assert.doesNotMatch(leave.task,/true/);
        assert.match(leave.task,/正式退水/);assert.match(leave.task,/没有选票/);
        assert.match(end.task,/保留候选资格/);
        assert.equal(moveArgs(p,withdraw,{standing:true}),null);
        assert.deepEqual(moveArgs(p,withdraw,{standing:false}),{standing:false});
    }
    p.room.current_game.vote.kind='exile';p.self.actions=[];assert.equal(moveArgs(p,withdraw,{standing:false}),null);
});

test('public changes and seat references use the full visible table and independent stream sequences',()=>{
    const p=player(), b=p.room.current_game;
    for(const [key,value] of [['sheriff',3],['badge_discarded',true],['bear_roared',true],['speech',{order:[2,3],index:0,current:2,next:3}]]){
        const old=decisionBasis(p,[]);b[key]=value;
        assert.notEqual(decisionBasis(p,[]),old,key);
    }
    assert.equal(inspect(p).public.badgeDiscarded,true);
    const events=[{event:'public_skill_used',targets:[3]}, {event:'vote_result',seats:[3]},
        {event:'ballots',votes:[{seat:1,target:3}]}, {event:'ballots',votes:[{seat:3,target:1}]},
        {event:'ballots',votes:[{seat:1,target:2,weight:3}]}];
    const rows=events.map((e,i)=>({stream:'public',event:{...e,seq:String(i+1)}}));
    assert.deepEqual(inspect(p,rows,'3号').recalled.map(r=>r.event.seq),['1','2','3','4']);
    assert.notEqual(decisionBasis(p,rows),decisionBasis(p,rows.slice(0,-1)));
});

test('live acceptance requires a formal withdrawal after speaking and a common wolf target in the conversation window',()=>{
    const report={election:[
        ...[0,2,4].map(seat=>({seat,phase:'sheriff_signup',action:'sheriff_candidacy',standing:true})),
        {seat:4,phase:'sheriff_speech',action:'game_chat',channel:'game',text:'我愿退水'},
        {seat:4,phase:'sheriff_speech',action:'sheriff_candidacy',standing:false},
        ...[1,3,5].map(seat=>({seat,window_id:'8',phase:'sheriff_vote',action:'vote',target:0}))],
        eligibleVoters:[{window:'8',seats:[1,3,5]}],
        wolfDiscussion:[{window_id:'5',seat:1,action:'game_chat',text:'建议刀2'}, {window_id:'5',seat:3,action:'game_chat',text:'我赞同'},
            ...[1,3].map(seat=>({seat,window_id:'5',action:'use_skill',targets:[2]}))],
        wolfExchanges:[{seat:1,window_id:'5',provider:'deepseek',text:'建议刀2',heard:[]},{seat:3,window_id:'5',provider:'openai',text:'我赞同',heard:['建议刀2']}]};
    assert.equal(verifyElection(report).target,2);
    const restarted=structuredClone(report);
    restarted.election=restarted.election.map(a=>({...a,night:2}));
    restarted.election.unshift({...restarted.election[0],seat:1,night:1});
    assert.equal(verifyElection(restarted).withdrawn,4,'voters regain eligibility when a fresh campaign starts');
    restarted.election.filter(a=>a.action==='vote').forEach(a=>{a.night=3;});
    assert.throws(()=>verifyElection(restarted),'ballots from a later election cannot verify an earlier withdrawal');
    const pk=structuredClone(report);
    const withdrawal=pk.election.splice(4,1)[0];
    pk.election.push({...withdrawal,phase:'tie_speech',voteKind:'sheriff'});
    assert.throws(()=>verifyElection(pk),'first-round votes cannot confirm eligibility after a later PK withdrawal');
    pk.election.push(...pk.election.filter(a=>a.phase==='sheriff_vote').map(a=>({...a,phase:'tie_vote',voteKind:'sheriff',window_id:'12'})));
    pk.eligibleVoters.push({window:'12',seats:[1,3,5]});
    assert.equal(verifyElection(pk).withdrawn,4);
    pk.election.pop();
    assert.throws(()=>verifyElection(pk),'a missing PK ballot cannot pass');
    pk.eligibleVoters.pop();
    pk.election=pk.election.map(a=>({...a,voteKind:'exile'}));
    assert.throws(()=>verifyElection(pk),'an exile PK cannot furnish a campaign withdrawal');
    for(const change of [r=>r.election.splice(2,1),r=>r.election.splice(4,1),r=>r.election.reverse(),
        r=>r.election.pop(),r=>{r.election[5].seat=0;r.eligibleVoters[0].seats[0]=0;},r=>r.election[3].channel='faction',
        r=>r.wolfDiscussion[3].targets=[0],r=>r.wolfDiscussion[3].window_id='6',r=>r.wolfExchanges[1].heard=[],
        r=>r.wolfExchanges[0].window_id='6',r=>r.wolfDiscussion.splice(1,0,r.wolfDiscussion.pop())]){
        const copy=structuredClone(report);change(copy);assert.throws(()=>verifyElection(copy));
    }
});

test('an interleaved private snapshot cannot acquire another paired window’s election vote',()=>{
    const context=new EventEmitter(),page=new EventEmitter(),socket=new EventEmitter();
    const trace=watchRoom(context);
    context.emit('page',page);page.emit('websocket',socket);
    const envelope={room_id:'0',game_id:'1',window_id:'8',version:'10',public_seq:'9'};
    const frame=m=>socket.emit('framereceived',{payload:JSON.stringify(m)});
    const board={...envelope,event:'room_snapshot',current_game:{phase:'sheriff_vote'}};
    const hand={...envelope,event:'private_snapshot',current_game:{seat:2},actions:[{action:'vote'}]};
    frame(board);
    for(const mismatch of [{version:'9'},{window_id:'7'},{game_id:'2'},{public_seq:'8'}]){
        frame({...hand,...mismatch});assert.equal(trace.electionVoters.size,0);
    }
    frame(hand);assert.deepEqual([...trace.electionVoters.get('8')],[2]);
    // Free fixture setup can span several deals. The match report counts only accepted game writes.
    for(const [id,data,ok] of [
        ['1',{action:'start'},true],
        ['2',{action:'vote',game_id:'1',window_id:'8',target:1},true],
        ['3',{action:'vote',game_id:'1',window_id:'8',target:3},false],
    ]){
        socket.emit('framesent',{payload:JSON.stringify({request_id:id,data})});
        frame({request_id:id,ok});
    }
    assert.deepEqual(trace.accepted.map(a=>[a.seat,a.action,a.target]),[[2,'vote',1]]);
    assert.deepEqual(trace.acceptedCounts,{vote:1});
    assert.equal(trace.rejected.length,1);
    frame({...board,window_id:'9',version:'11',current_game:{phase:'exile_vote'}});
    frame({...hand,current_game:{seat:3}});frame({...hand,window_id:'9',version:'11',current_game:{seat:3}});
    assert.deepEqual([...trace.electionVoters.keys()],['8']);assert.deepEqual([...trace.electionVoters.get('8')],[2]);
    for(const [window_id,kind] of [['10','exile'],['11','sheriff']]){
        const stamp={window_id,version:String(Number(window_id)+10)};
        frame({...board,...stamp,current_game:{phase:'tie_vote',vote:{kind}}});
        frame({...hand,...stamp});
    }
    assert.deepEqual([...trace.electionVoters.keys()],['8','11']);
});

test('the fixture gives each newly observed game window its own time to act',async t=>{
    let now=1000, polls=0, settled=false;
    t.mock.method(Date,'now',()=>now);
    const windows=[{room:'3',game:'0',window:'10'},{room:'3',game:'0',window:'11'},
        {room:'3',game:'1',window:'11'},{room:'4',game:'1',window:'11'}];
    let firstSeen;
    const host={
        locator(selector){
            assert.equal(selector,'[data-outcome]');
            return {count:async()=>Number(settled),getAttribute:async()=>'victory'};
        },
        async evaluate(){
            now+=300;
            if(polls<windows.length){
                firstSeen=now;
                polls++;
            }
            return {...windows[polls-1]};
        },
    };
    const server={advance:async view=>{
        assert.deepEqual(view,windows.at(-1));
        assert.ok(now-firstSeen>450,'the next window has had time to receive a model response');
        if(view.window==='11'){
            // A player finished the turn between the UI observation and the worker's clock check.
            windows.push({...view,window:'12'});
            return false;
        }
        settled=true;
        return true;
    }};
    assert.equal(await finishBoard(host,server,{lastActivity:0}),'victory');
});

test('every tool has a local execution policy and only notebook writes survive a closed window',async()=>{
    const groups=[['recall','update_note','append_note','delete_note'],['speak','faction_chat','collaboration_chat_21'],['use_skill_7','vote','sheriff_candidacy','reply_32'],
        ['pass'],['wait'],['end_speak']];
    const names=groups.flat();
    for(const [priority,tools] of groups.entries())for(const tool of tools){
        const policy=toolPolicy(tool);
        assert.equal(policy.priority,priority,tool);
        assert.equal(policy.batchGroup,tool.endsWith('_note')?'notes':
            ['pass','wait','end_speak'].includes(tool)?null:tool.replace(/_\d+$/,''),tool);
        assert.equal(policy.stopOnFailure,['speak','use_skill_7','vote','sheriff_candidacy','pass','wait','end_speak'].includes(tool),tool);
        assert.equal(policy.allowAfterWindow,['append_note','update_note','delete_note'].includes(tool),tool);
        assert.equal(policy.executor,tool.endsWith('_note')?'note':tool==='recall'||tool==='wait'?tool:'game',tool);
    }
    assert.equal(toolPolicy('unrecognized').allowAfterWindow,false);
    const calls=names.map((tool,index)=>({tool,index,id:String(index),batchId:'saved',args:{allowAfterWindow:true},allowAfterWindow:true}));
    const live=names.map(action=>({action}));
    const saved=JSON.parse(JSON.stringify(startBatch('1',calls,live)));
    const ran=[];
    const steps=await executeBatch(saved,()=>({window:'2',permissions:{live,passCompleted:false}}),async call=>{
        ran.push(call.tool);
        return {state:'success',detail:'ok'};
    },()=>{},async()=>{});
    assert.deepEqual(ran,['update_note','append_note','delete_note']);
    assert.ok(steps.filter(s=>!s.tool.endsWith("_note")).every(step=>step.state==='expired'));
});

test('the provider receives instructions to batch separate recall queries and act on their results',async t=>{
    let wire;
    const request=mockDecisionRequest(t,body=>wire=body);
    const p=player([{action:'vote',candidates:[1,null]}]);
    await request(p,[],false,'',{localActions:[{action:'recall'}]});
    const system=wire.messages.find(m=>m.role==='system').content;
    assert.match(system,/同一回复中，recall、.*可重复调用/);
    assert.match(system,/同一回复中一次性提交.*全部 recall.*每个查询各调用一次/);
    assert.match(system,/feedback\.steps.*value.*收到结果后直接行动.*分多轮反复回查.*超时/);
    assert.match(system,/笔记与回查最先按原顺序执行，失败不阻断/);
    assert.match(wire.tools.find(t=>t.function.name==='recall').function.description,/同一回复中分别调用 recall/);
});

test('serialized and online batches consume the same receipts before moving to the next window or permission',()=>{
    const calls=['end_speak','sheriff_candidacy','speak','append_note'].map((tool,index)=>({tool,index,id:'call_'+index,batchId:'reply',args:{}}));
    const offered=calls.map(c=>({action:c.tool}));
    const permissions={live:offered,passCompleted:false};
    const start=startBatch('11',calls,offered,{privateSeq:'31',waitBasis:'31'});
    const run=(reload,cross)=>{
        let progress=start, receipt, next;
        const executed=[];
        do {
            if(reload)progress=JSON.parse(JSON.stringify(progress));
            const window=cross && executed.includes(2)?'12':'11';
            next=advanceBatch(progress,{window,permissions},receipt);
            progress=next.progress;
            if(next.effect==='execute'){
                assert.equal(advanceBatch(progress,{window,permissions,replayPending:true}).effect,next.call.tool==='append_note'?'execute':'wait');
                executed.push(next.call.index);
                receipt={state:'success',detail:'ok',sequence:next.call.tool==='speak'?'41':undefined};
            } else if(next.effect==='apply')receipt=next.receipt;
        } while(next.effect!=='done');
        return {steps:progress.completed.map(s=>[s.index,s.state,s.sequence]),executed};
    };
    for(const cross of [true,false])assert.deepEqual(run(true,cross),run(false,cross));
    assert.deepEqual(run(true,true).executed,[3,2]);
    assert.deepEqual(run(true,true).steps.map(s=>s[1]),['success','success','expired','expired']);
    assert.deepEqual(run(true,false).executed,[3,2,1,0]);
    const vote={action:'vote'}, call={tool:'vote',batchId:'reply',index:0,id:'vote',args:{target:3}};
    const ballot=startBatch('11',[call],[vote]);
    const change=advanceBatch(ballot,{window:'11',permissions:{...permissions,live:[]}});
    assert.equal(change.effect,'apply');
    assert.equal(change.receipt.state,'failed');
    assert.equal(advanceBatch(ballot,{window:'11',permissions:{...permissions,live:[vote]}}).effect,'execute');
});

test('a sorted batch stops on its first blocking failure and the window budget counts model requests',async()=>{
    const calls=['end_speak','use_skill_2','speak','recall','append_note','reply_5','pass','wait'].map((tool,index)=>
        ({tool,index,id:String(index),args:{},invalid:tool==='reply_5',error:tool==='reply_5' ? 'choice 未提供，应填写 accept 或 reject' : undefined}));
    const submitted=[];
    const run=(calls,execute)=>{
        const live=calls.map(c=>({action:c.tool}));
        return executeBatch(startBatch('1',calls,live),()=>({window:'1',permissions:{live,passCompleted:false}}),execute,()=>{},async()=>{});
    };
    const steps=await run(calls,async c=>{
        submitted.push(c.tool);
        return c.tool==='use_skill_2' ? {state:'failed',detail:'invalid_target'} : {state:'success',detail:'已完成'};
    });
    assert.deepEqual(submitted,['recall','append_note','speak','use_skill_2']);
    assert.deepEqual(steps.map(s=>s.index),[3,4,2,1,5,6,7,0]);
    assert.deepEqual(steps.map(s=>s.state),['success','success','success','failed','skipped','skipped','skipped','skipped']);
    assert.equal(steps[3].detail,'invalid_target');
    assert.match(steps[4].detail,/前项未成功，未执行.*choice 未提供，应填写 accept 或 reject/);
    for (const waitOffered of [true,false]) {
        const batch=['end_speak','wait','speak'].map((tool,index)=>({tool,index,id:String(index),args:{},
            invalid:tool==='wait' && !waitOffered,error:tool==='wait' && !waitOffered ? '未提供此工具' : undefined}));
        const ordered=await run(batch,async()=>({state:'success',detail:'已完成'}));
        assert.deepEqual(ordered.map(s=>[s.tool,s.state]),[
            ['speak','success'],['wait',waitOffered ? 'success' : 'failed'],['end_speak',waitOffered ? 'success' : 'skipped'],
        ]);
    }
});

test('a failed tool only stops the remaining sorted calls when its local policy requires it',async()=>{
    const run=async(names,{errors=[],hidden=[],closed=false,receipt}={})=>{
        const calls=names.map((tool,index)=>({tool,index,id:String(index),batchId:'K',args:{},
            invalid:errors.includes(tool),error:errors.includes(tool)?'参数错误':undefined,stopOnFailure:tool==='recall'}));
        const offered=names.map(action=>({action})), live=offered.filter(a=>!hidden.includes(a.action));
        const batch=JSON.parse(JSON.stringify(startBatch('1',calls,offered)));
        const steps=await executeBatch(batch,()=>({window:closed?'2':'1',permissions:{live,passCompleted:false}}),
            async()=>({state:'success',detail:'ok'}),()=>{},async()=>{},receipt);
        return steps.map(s=>s.tool+'='+s.state);
    };
    assert.deepEqual(await run(['append_note','end_speak','reply_2','speak','recall','use_skill_1'],{errors:['recall','speak']}),
        ['append_note=success','recall=failed','speak=failed','reply_2=skipped','use_skill_1=skipped','end_speak=skipped']);
    assert.deepEqual(await run(['append_note','reply_7','reply_9','faction_chat','recall'],
        {hidden:['reply_7'],errors:['recall','faction_chat']}),
        ['append_note=success','recall=failed','faction_chat=failed','reply_7=failed','reply_9=success']);
    assert.deepEqual(await run(['append_note','vote'],{closed:true,errors:['vote']}),
        ['append_note=success','vote=expired']);
    assert.deepEqual(await run(['reply_7','reply_9'],{receipt:{state:'unconfirmed',detail:'核对中'}}),
        ['reply_7=unconfirmed','reply_9=skipped']);
    assert.deepEqual(await run(['reply_7','reply_9'],{receipt:{state:'failed',detail:'invalid_target'}}),
        ['reply_7=failed','reply_9=success']);
});

test('round accounting distinguishes partial progress from a blocking failure',()=>{
    const failed=tool=>({tool,state:'failed'}), ok=tool=>({tool,state:'success'});
    for(const tool of ['vote','wait','recall'])
        assert.equal(roundOutcome([failed('recall'),ok(tool)]),'incomplete');
    assert.equal(roundOutcome([ok('vote'),failed('append_note')]),'incomplete');
    assert.equal(roundOutcome([ok('speak'),failed('use_skill_3')]),'failed');
    assert.equal(roundOutcome([failed('recall'),failed('delete_note')]),'failed');
    assert.equal(roundOutcome([ok('speak'),ok('end_speak')]),'success');
    assert.equal(roundOutcome([{tool:'vote',state:'expired'}]),'incomplete');
});

test('a late vote correction preserves the earlier recall error and committed note',()=>{
    const batch=noteBatch('1','A',['recall',{query:'更早'}],['vote',{target:4}],['append_note',{text:'我的判断'}]);
    const steps=batch.remaining.map((call,i)=>({...call,state:['failed','success','unconfirmed'][i],detail:''}));
    const entry={window:'1',outcome:'等待确认',steps,priorFailures:2};
    const corrected=correctDecision(entry,{window:'1',steps},{batchId:'A',index:1},{state:'accepted'});
    assert.deepEqual(corrected.steps.map(s=>s.state),['failed','success','success']);
    assert.equal(corrected.decision.failures,2);
});

test('recordings prefer the game action to successful recall, wait and notebook tools',()=>{
    const step=(tool,state='success')=>({tool,state,detail:tool});
    assert.equal(batchOutcome([step('recall'),step('vote','expired'),step('append_note')]),'已过期');
    assert.equal(batchOutcome([step('faction_chat'),step('wait'),step('update_note')]),'faction_chat');
    assert.equal(batchOutcome([step('recall','failed'),step('append_note'),step('vote')]),'vote');
    assert.equal(batchOutcome([step('vote'),step('update_note','failed')]),'vote');
});

test('notes interleave with recall in source order and survive later failures, handoff and expiry',async()=>{
    const calls=['update_note','recall','end_speak','wait','append_note','pass','vote','speak','recall']
        .map((tool,index)=>({tool,index,id:String(index),batchId:'reply',args:{}}));
    const live=calls.map(c=>({action:c.tool}));
    for(const fault of ['none','expired','single','invalid_target','storage','length']){
        const applied=[];
        const batch=startBatch('1',structuredClone(calls),live);
        if(fault==='length')Object.assign(batch.remaining[0],{invalid:true,error:'最多 200 个码点'});
        const steps=await executeBatch(batch,()=>({window:'1',permissions:{live,passCompleted:false}}),async c=>{
            applied.push(c.index);
            if(c.tool==='vote' && fault==='expired')return {state:'expired',expiry:'deadline_passed',detail:''};
            if(c.tool==='vote' && fault==='single')return {state:'expired',detail:'deadline_passed'};
            if(c.tool==='vote' && fault==='invalid_target')return {state:'failed',detail:fault};
            if(c.index===0 && fault==='storage')return {state:'failed',detail:'笔记写入失败'};
            return {state:'success',detail:'ok'};
        },()=>{},async()=>{});
        assert.deepEqual(steps.map(s=>s.index),[0,1,4,8,7,6,5,3,2]);
        if(fault==='invalid_target'){
            assert.deepEqual(applied,[0,1,4,8,7,6]);
            assert.ok(steps.slice(6).every(s=>s.state==='skipped'));
        }else if(fault==='expired'){
            assert.deepEqual(applied,[0,1,4,8,7,6]);
            assert.ok(steps.slice(5).every(s=>s.state==='expired'));
        }else if(fault==='single'){
            assert.equal(steps[5].state,'expired');
            assert.ok(steps.slice(6).every(s=>s.state==='success'));
        }else if(fault==='none')assert.ok(steps.every(s=>s.state==='success'));
        else {
            assert.equal(steps[0].state,'failed');
            assert.ok(steps.slice(1).every(s=>s.state==='success'));
        }
    }
});

function writeNotes(seat,batch,archive,stream='A'){
    const work=seat.begin(batch,archive,'7',stream);
    return executeBatch(batch,()=>({window:null,closed:true,permissions:{live:[],passCompleted:false}}),
        work.write,()=>{},async()=>{});
}

function detachedNotes(batch){
    return {...batch,completed:batch.remaining.map(call=>({...call,state:'note_pending',detail:'笔记保存中'})),remaining:[]};
}

function noteBatch(window,batchId,...edits){
    const calls=edits.map(([tool,args,error],index)=>({tool,args,...error && {invalid:true,error},id:String(index),index,batchId}));
    return startBatch(window,calls,calls.map(call=>({action:call.tool})));
}

function noteArchive(){
    const books=new Map();
    return {
        async notebook(game,stream){return books.get(game+'/'+stream) ?? emptyNotebook();},
        async writeNote(game,stream,window,step,edit){
            const next=editNotebook(await this.notebook(game,stream),window,step,edit);
            books.set(game+'/'+stream,next);
            return next;
        },
    };
}

test('uint32 notebook IDs wrap to a usable zero and never rewind on delete',()=>{
    const zero=editNotebook({...emptyNotebook(),lastId:0xffffffff},'1',{batchId:'A',index:0},{tool:'append_note',text:'零'});
    assert.deepEqual(zero.notes,[{id:0,text:'零'}]);
    for(const tool of ['update_note','delete_note']){
        const edit=tool==='delete_note'?{tool,id:0}:{tool,id:0,text:'替换'};
        const args=tool==='delete_note'?{note_id:0}:{note_id:0,text:'替换'};
        assert.deepEqual(parseToolInput(toolInput({action:tool},zero.notes),args),{args});
        const step={batchId:'B',index:0};
        const saved=editNotebook(zero,'1',step,edit);
        assert.equal(editNotebook(saved,'1',step,edit),saved);
        assert.equal(noteReceipt(saved,'1',step).noteId,tool==='delete_note'?0:1);
        const next=editNotebook(saved,'2',step,{tool:'append_note',text:'新'});
        assert.equal(next.notes.at(-1).id,tool==='delete_note'?1:2);
    }
});

test('expired and invalid notes leave later calls runnable and charge only successful writes',async()=>{
    const archive=noteArchive(), seat=new GameMemory('A').notebook;
    const write=batch=>writeNotes(seat,batch,archive);
    await seat.load(archive,'7','A');
    const menu=[];
    assert.equal(seat.offer(menu,'1',true),2);
    assert.deepEqual(menu,[{action:'append_note'}]);
    await write(noteBatch('1','A',['append_note',{text:'第一条'}],['append_note',{text:'第二条'}]));
    const newer=noteBatch('3','B',['update_note',{note_id:1,text:'新判断'}]);
    const later=noteBatch('2','C',['delete_note',{note_id:1}],['update_note',{note_id:1,text:'旧判断'}],
        ['delete_note',{note_id:2}],['append_note',{text:'追加'}]);
    const [updated,late]=await Promise.all([write(newer),write(later)]);
    assert.deepEqual(late.map(s=>s.state),['expired','expired','success','success']);
    assert.deepEqual(seat.notes,[{id:3,text:'新判断'},{id:4,text:'追加'}]);
    assert.deepEqual(await write(newer),updated);
    assert.deepEqual(await write(later),late);
    const errors=await write(noteBatch('2','D',['update_note',{note_id:2,text:'过期'}],
        ['append_note',{text:'啊'.repeat(201)},'超长'],['append_note',{text:'继续'}]));
    assert.deepEqual(errors.map(s=>s.state),['expired','failed','success']);
    assert.equal(seat.offer([],'2',true),0);
    assert.equal(seat.offer([],'3',true),1);
    assert.deepEqual(seat.notes,[{id:3,text:'新判断'},{id:4,text:'追加'},{id:5,text:'继续'}]);
});

test('a notebook storage failure still allows later calls after a validation error',async()=>{
    const seat=new GameMemory('A').notebook;
    let attempts=0;
    const archive={async writeNote(){attempts++;throw new Error('offline');}};
    const steps=await writeNotes(seat,noteBatch('1','bad',['append_note',{},'invalid'],
        ['append_note',{text:'A'}],['append_note',{text:'B'}]),archive);
    assert.equal(attempts,2);
    assert.deepEqual(steps.map(step=>step.state),['failed','failed','failed']);
    assert.equal(seat.failed,true);
});

test('a full notebook can delete and append in one batch without reusing any ID',async()=>{
    const archive=noteArchive(), seat=new GameMemory('A').notebook;
    const write=batch=>writeNotes(seat,batch,archive);
    await write(noteBatch('1','A',...Array.from({length:16},(_,n)=>['append_note',{text:String(n)}])));
    const menu=[];
    assert.equal(seat.offer(menu,'1',true),1);
    assert.deepEqual(menu.map(a=>a.action),['append_note','update_note','delete_note']);
    const edits=await write(noteBatch('1','B',['append_note',{text:'已满'}],['delete_note',{note_id:8}],['delete_note',{note_id:16}],
        ['append_note',{text:'甲'}],['append_note',{text:'乙'}]));
    assert.equal(edits[0].state,'failed');
    assert.deepEqual(edits.slice(1).map(step=>step.value.id),[8,16,17,18]);
    assert.equal(seat.notes.length,16);
    assert.equal(seat.notes[7].id,9);
    assert.equal(seat.offer([],'1',true),0);
    await write(noteBatch('2','C',...seat.notes.map(({id})=>['delete_note',{note_id:id}])));
    assert.deepEqual(seat.notes,[]);
    await write(noteBatch('2','D',['append_note',{text:'清空后'}]));
    assert.deepEqual(seat.notes,[{id:19,text:'清空后'}]);
});

test('rehosting restores queued writes in order and isolates a private stream switched mid-write',async()=>{
    const memory=new GameMemory('A'), state=new WindowState('2'), archive=noteArchive();
    const first=noteBatch('1','A',['append_note',{text:'早'}]), second=noteBatch('2','B',['append_note',{text:'晚'}]);
    memory.notebook.pending.push(detachedNotes(first),detachedNotes(second));
    state.attempts=5;
    state.history.base=1;
    state.history.rounds.set('B','incomplete');
    state.history.rounds.set('C','failed');
    const saved=JSON.parse(JSON.stringify(checkpoint(memory,state)));
    const restored=restoreMemory('A',saved), {pending}=restored.notebook;
    const same=restoreWindow('2',saved,pending), next=restoreWindow('3',saved,pending);
    assert.deepEqual([same.attempts,same.failures,next.attempts,next.failures],[5,2,0,0]);
    const held=Promise.withResolvers();
    const baseWrite=archive.writeNote.bind(archive);
    archive.writeNote=async(...args)=>{
        const result=await baseWrite(...args);
        if(args[1]==='A' && args[2]==='1')await held.promise;
        return result;
    };
    const writes=pending.map(batch=>restored.notebook.begin(batch,archive,'7','A').finish(batch.completed));
    const other=restoreMemory('B');
    await writeNotes(other.notebook,noteBatch('2','B',['append_note',{text:'另一席'}]),archive,'B');
    held.resolve();
    const [early,late]=await Promise.all(writes);
    assert.deepEqual(restored.notebook.notes,[{id:1,text:'早'},{id:2,text:'晚'}]);
    assert.deepEqual(other.notebook.notes,[{id:1,text:'另一席'}]);
    assert.equal(remainingNoteBatches(await archive.notebook('7','A'),'2'),1);
    same.history.correct('B',late);
    same.history.correct('A',early);
    assert.equal(same.failures,1);
    assert.equal(next.failures,0);
});

test('restoring a pending write preserves interleaved results without repeating a confirmed game action',async()=>{
    const archive=noteArchive(), memory=new GameMemory('A'), state=new WindowState('2');
    const batch=noteBatch('2','B',['vote',{target:3}],['append_note',{text:'B1'}],['recall',{}],['append_note',{text:'B2'}]);
    const completed=batch.remaining.map((c,i)=>({...c,state:i%2===0?'note_pending':'success',detail:'ok'}));
    const pending={...batch,completed,remaining:[]};
    memory.notebook.pending.push(pending);
    await archive.writeNote('7','A','2',{batchId:'B',index:1},{tool:'append_note',text:'B1'});
    const saved=JSON.parse(JSON.stringify(checkpoint(memory,state)));
    const restored=restoreMemory('A',saved), [job]=restored.notebook.pending;
    const window=restoreWindow('2',saved,restored.notebook.pending);
    assert.equal(window.pendingBatch,undefined);
    const steps=await restored.notebook.begin(job,archive,'7','A').finish(job.completed);
    assert.deepEqual(steps.map(s=>[s.tool,s.index,s.value?.id]),[
        ['append_note',1,1],['recall',2,undefined],['append_note',3,2],['vote',0,undefined]]);
    assert.deepEqual(restored.notebook.notes,[{id:1,text:'B1'},{id:2,text:'B2'}]);
    assert.deepEqual(steps[3],completed[3]);
});

test('recovery accepts only a matching window, batch and step before settling an interrupted command',()=>{
    const state=new WindowState('3'), step={batchId:'A',index:0};
    state.pendingBatch=startBatch('2',[{...ballotCall,...step}],[{action:'vote'}]);
    state.pendingBatch.phase='wire';
    const receipt={window:'2',step,id:'cmd',action:{action:'vote'},args:ballotCall.args,state:'accepted'};
    for(const mismatch of [{window:'3'},{step:{...step,index:1}},{step:{...step,batchId:'B'}}]){
        const write={...receipt,...mismatch};
        assert.equal(ownsSavedWrite(state.pendingBatch,write),false);
        assert.equal(recoverProgress(state,write).receipt.state,'unconfirmed');
    }
    const result=recoverProgress(state,receipt);
    assert.equal(result.receipt.state,'success');
    assert.equal(result.confirmed.commandId,'cmd');
    assert.equal(state.consumed.size,0);
});

test('a late vote corrects the original step without changing earlier notes or a newer decision',()=>{
    const step={batchId:'A',index:0};
    const batch=noteBatch('1','A',['vote',{target:3}],['delete_note',{note_id:1}],['append_note',{text:'迟到'}]);
    const steps=batch.remaining.map((call,i)=>({...call,state:['expired','success','unconfirmed'][i],detail:''}));
    const entry={window:'1',steps,outcome:'待核对',priorFailures:2};
    const feedback=mergeFeedback({window:'1',steps},{window:'2',detail:'新一窗'});
    const result=correctDecision(entry,feedback,step,{state:'accepted'});
    assert.equal(result.decision.failures,2);
    assert.equal(correctDecision(result.decision,result.feedback,step,{state:'accepted'}),undefined);
    assert.deepEqual(result.feedback.previousBatch.steps.map(s=>s.state),['expired','success','success']);
    assert.deepEqual(result.feedback.corrections.map(s=>[s.window,s.tool,s.state]),[['1','vote','success']]);
    assert.equal(result.feedback.detail,'新一窗');
    assert.equal(result.feedback.window,'2');
});

test('localized role, trigger and skill labels never enter recall, the prompt or eligibility',t=>{
    const p=player();
    const skill='inspect_alignment', passive='detect_neighbor_wolf';
    p.room.current_game.configuration.rules.sheriff=true;
    p.room.current_game.configuration.rules.sheriff_badge_explosion='single';
    p.self.current_game.skills=[{skill,skill_instance_id:'12'}];
    const rows=[{stream:'private',event:{seq:'1',event:'knowledge',kind:'skill_received',skill}}];
    const query=skills[skill].name;
    const observe=()=>observation({pair:p,actions:[],rows,gap:false,remaining:20000,recall:query,feedback:''});
    const prompt=observe();
    const expected=recallPage(rows,query);
    assert.equal(expected.entries.length,1);
    for(const item of [ui.skills[skill],ui.skills[passive],ui.roles.seer,ui.badgeExplosion.modes]){
        const original={...item};
        t.after(()=>Object.assign(item,original));
    }
    for(const label of ['Inspect','自动触发','']){
        Object.assign(ui.skills[skill],{name:label,trigger:label});
        Object.assign(ui.skills[passive],{name:label,trigger:label});
        ui.roles.seer.name=label;
        ui.badgeExplosion.modes.single=label;
        assert.equal(ui.passiveSkills.has(skill),false);
        assert.equal(ui.passiveSkills.has(passive),true);
        assert.equal(observe(),prompt);
        assert.deepEqual(recallPage(rows,query),expected);
        assert.deepEqual(recallPage(rows,'受赠').entries,expected.entries);
    }
});

test('display details cannot validate a malformed call or determine whether a reopened ballot keeps its slot',()=>{
    const live=[{action:'vote',candidates:[3]}], context={window:'1',permissions:{live,passCompleted:false}};
    for(const detail of ['','已受理','deadline_passed']){
        const invalid={...ballotCall,invalid:true,error:detail};
        const next=advanceBatch(startBatch('1',[invalid],live),context);
        assert.equal(next.receipt.state,'failed');
        const receipt={state:'vote_reopened',id:'cmd',sequence:'6',protocolCheck:{lastSequence:'5'}};
        const reopened=actionResult(receipt,ballotCall.args);
        const unknown=actionResult({...receipt,state:'unknown'},ballotCall.args);
        assert.equal(holdsPendingBatch({...reopened,detail,nextAction:''}),false);
        assert.equal(holdsPendingBatch({...unknown,detail,nextAction:'相同提示'}),true);
        assert.equal(holdsPendingBatch({...reopened,detail,protocolCheck:{lastSequence:'6'}}),true);
    }
    assert.equal(exhausted({failures:0,count:10}),'requests');
    assert.equal(exhausted({failures:3,count:1}),'failures');
});

test('late automatic corrections follow the exact step even if another result has the same empty label',()=>{
    const step={batchId:'automatic',index:0};
    const steps=[{...ballotCall,...step,state:'unconfirmed',detail:''}];
    const entry={kind:'automatic',reason:'',window:'1',steps,outcome:''};
    const newer={...steps[0],batchId:'new'};
    const feedback={window:'2',automatic:true,detail:'',steps:[newer],
        previousBatch:{window:'1',steps,automatic:true,detail:''}};
    const result=correctDecision(entry,feedback,step,{state:'accepted'},'');
    assert.equal(result.feedback.detail,'');
    assert.deepEqual(result.feedback.steps,[newer]);
    assert.equal(result.feedback.previousBatch.steps[0].state,'success');
    assert.equal(result.feedback.previousBatch.detail,'，'+result.decision.outcome);
    assert.equal(correctDecision(result.decision,result.feedback,step,{state:'accepted'},''),undefined);
});

test('internal recovery markers are excluded even from nested prompt feedback',()=>{
    const p=player();
    const data={pair:p,actions:[],rows:[],gap:false,remaining:15000,recall:''};
    const step={...ballotCall,detail:'',state:'unconfirmed'};
    const feedback=s=>({window:'8',steps:[s],corrections:[s],previousBatch:{window:'7',steps:[s]},modelBeforeAutomatic:{window:'8',steps:[s]}});
    const clean=observation({...data,feedback:feedback(step)});
    const flags=feedback({...step,invalid:true,expiry:'deadline_passed',invalidated:true});
    assert.equal(observation({...data,feedback:{...flags,requestFailed:true}}),clean);
});

test('an incomplete validation checkpoint cannot turn a malformed handoff into a legal command',()=>{
    const live=[{action:'end_speech'}];
    const call={batchId:'B',index:0,id:'f',tool:'end_speak',args:{},error:''};
    const restore=c=>restoreWindow('5',{window:'5',count:1,pendingBatch:startBatch('5',[c],live)},[]).pendingBatch;
    assert.equal(restore(call),undefined);
    const batch=restore({...call,invalid:true});
    assert.equal(advanceBatch(batch,{window:'5',permissions:{live,passCompleted:false}}).receipt.state,'failed');
});

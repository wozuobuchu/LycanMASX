import assert from 'node:assert/strict';
import test from 'node:test';
import {roleGuide} from '../src/data/role-abilities.ts';
import {skills} from '../src/data/skills.ts';
import {EventEmitter} from 'node:events';
import {finishBoard,watchRoom} from './hosted-room.mjs';
import {verifyElection} from './election-evidence.mjs';
import {decide} from '../src/ai/model.ts';
import {refreshMoveDeadlines,requestMove} from '../src/ai/scheduler.ts';
import {actionsFor,decisionBasis,evidenceWaters,historyAtDecision,moveArgs,observation,recallPage,relevantChat} from '../src/ai/turn.ts';
import {campaignEvidence,Recordings} from '../src/storage/recordings.ts';

function player(actions=[]){
    return {room:{running:true,game_id:'7',window_id:'8',current_game:{window_id:'8',phase:'collaboration',day:1,night:2,
        participants:[{seat:3,display_name:'三号',alive:true}],configuration:{deck:{},rules:{victory:'eliminate_group',public_ballots:false}},candidates:[]},
        last_result:{cards:[{seat:3,role:'hidden-next'}]}},self:{user_id:'22',private_stream_id:'10',actions,chat:{collaboration:'write'},
        current_game:{seat:2,role:'seer',dealt_role:'seer',faction:1,known_wolves:[],skills:[],submitted:[],knowledge:[]}}};
}
const inspect=(p,rows=[],query='',previous={})=>JSON.parse(observation(p,actionsFor(p),rows,false,20000,query,'',previous));
const decision=id=>({action:'decision',decision_id:id,choices:['accept','reject'],candidates:[3],min_targets:1,max_targets:1});
const chat=id=>({action:'game_chat',channel:'collaboration',decision_id:id});
const move={targets:[3],helpers:[],choice:'accept',text:'同意'};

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

function mockDecisionRequest(t) {
    let delivered;
    t.mock.method(globalThis,'fetch',async (_url,init)=>{
        const body=JSON.parse(init.body);
        delivered=JSON.parse(body.messages.find(m=>m.role==='user').content);
        const move={option:0,targets:[],helpers:[],choice:'',text:'我的发言。'};
        return Response.json({id:'mock',model:body.model,created:1,choices:[{index:0,finish_reason:'tool_calls',
            message:{role:'assistant',content:null,tool_calls:[{id:'one',type:'function',function:{name:'choose_move',arguments:JSON.stringify(move)}}]}}]});
    });
    return async (p,rows=[],gap=false,query='')=>{
        const options=actionsFor(p);
        const result=await decide({provider:'deepseek',model:'mock',apiKey:'offline-test',reasoningEffort:'off',kind:'decision',timeoutMs:5000,
            observation:observation(p,options,rows,gap,20000,query,''),optionCount:options.length});
        assert.equal(result.ok,true);
        return delivered;
    };
}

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

test('ordinary wolf explosions call for exposure and an interruption, while a targeted explosion can remove a key role', async t => {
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
        assert.match(reminder, /发言.*票型.*发言顺序/);
        assert.match(reminder, /通常保留自爆.*已经暴露.*而且.*后面的好人发言.*才考虑自爆打断/);
        assert.match(reminder, /仅仅被质疑.*后面已经无人发言.*继续行动或等待/);
        if (role === 'white_wolf_king') {
            const option = view.options.find(a => a.skill === carry.skill);
            assert.deepEqual(option.candidates, carry.candidates);
            assert.match(option.task, /关键神职.*主动自爆带人/);
            assert.doesNotMatch(option.task, /已经暴露/);
        }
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

test('crow prompt separates private curse selections from public anonymous bonus votes',async t=>{
    const request=mockDecisionRequest(t), p=player([decision('1')]);
    const bonus={event:'crow_votes_added',window_id:'7',seq:'1',round:1,target:3,extra_votes:2};
    const selection={event:'knowledge',kind:'skill_choice',seq:'1',skill:'crow_curse',targets:[2]};
    Object.assign(p.self.current_game,{role:'crow',dealt_role:'crow',skills:[{skill:'crow_curse',previous_targets:[2]}]});
    const own=await request(p,[{stream:'public',event:bonus},{stream:'private',event:selection}]);
    assert.match(own.private.skills[0].rule,/不能连续两晚选同一原座/);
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
    assert.deepEqual(wolfKing,{role:'wolf_king',name:'狼王',summary:roleGuide.wolf_king.summary,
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
    for (const [role,guide] of Object.entries(roleGuide)) {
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
    assert.match(input.referencePlay,/移交窗口/);
    assert.deepEqual(input.private.skills.map(s=>s.rule),[skills.protect.effect,skills.poison.effect]);
    assert.deepEqual(input.private.skills.map(s=>s.remaining),[null,1]);
});

test('a shortened game clock frees a shared model slot before the next ballot expires',async t=>{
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
    const launch=(label,deadline,speechMode)=>requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey:'shared-clock',reasoningEffort:'low',optionCount:1,speechMode},
        deadline,controller.signal,()=>label,()=>{});
    const stale=launch('旧窗口',()=>calibrated);
    launch('同桌一',()=>end);
    launch('同桌二',()=>end);
    const ballot=launch('等候投票',()=>end-4000);
    assert.equal(started.has('等候投票'),false);
    calibrated=performance.now()+40;
    refreshMoveDeadlines();
    t.mock.timers.tick(40);
    await Promise.resolve();
    assert.equal(started.get('旧窗口').stopped,true,'the expired Worker must release its credential slot');
    assert.ok(started.has('等候投票'),'the queued ballot must start while it can still be submitted');
    started.get('等候投票').onmessage({data:{ok:true,move}});
    assert.equal((await stale).reason,'timeout');
    assert.equal((await ballot).ok,true);
    for(const [available,budget] of [[180000,60000],[16000,8000],[9000,9000]]){
        const end=performance.now()+available;
        const primary=launch('发言',()=>end,'primary');
        assert.equal(started.get('发言').timeoutMs,budget);
        t.mock.timers.tick(budget);
        assert.equal((await primary).reason,'timeout');
        assert.equal(started.get('发言').stopped,true);
        if(available>budget){
            const recovery=launch('补发',()=>end,'recovery');
            assert.equal(started.get('补发').timeoutMs,Math.min(60000,available-budget));
            started.get('补发').onmessage({data:{ok:true,move}});
            assert.equal((await recovery).ok,true);
        }
    }
});

test('overlapping 429s preserve the longest cooldown for that credential while another seat can start',async t=>{
    const descriptor=Object.getOwnPropertyDescriptor(globalThis,'Worker'), waiting=[];
    class ModelWorker {
        postMessage(request){assert.equal(request.observation, '本席投票 '+request.timeoutMs);waiting.push(this);}
        terminate(){}
    }
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:ModelWorker});
    t.after(()=>{if(descriptor)Object.defineProperty(globalThis,'Worker',descriptor);else delete globalThis.Worker;});
    const controller=new AbortController();
    t.after(()=>controller.abort());
    const end=performance.now()+2000;
    const launch=(key,deadline=()=>end,onStart=()=>{})=>requestMove({kind:'decision',provider:'deepseek',model:'mock',apiKey:key,reasoningEffort:'off',optionCount:1},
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
    waiting[2].onmessage({data:{ok:true,move}});
    assert.equal((await other).ok,true);
    assert.equal((await expired).reason,'timeout');
    assert.equal(waiting.length,3,'a queued job cannot spend a request during the longer cooldown');
    await started.promise;
    assert.equal((await shortened).reason,'timeout','a clock calibration can expire a queued call');
    assert.equal(waiting.length,4);
    waiting[3].onmessage({data:{ok:true,move}});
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
    assert.equal(moveArgs(p,first,move),null);assert.equal(moveArgs(p,chat('31'),move),null);
    assert.deepEqual(moveArgs(p,second,move),{choice:'accept',targets:[3]});assert.equal(relevantChat(p,e),false);
    const hand=p.self.current_game;
    hand.role='wolf_king';hand.faction=2;hand.known_wolves=[3];hand.mutual_wolves=[];
    const wolfChat={action:'game_chat',channel:'faction'};
    assert.ok(inspect(p).objective.includes('神职'));assert.ok(!actionsFor(p).some(a=>a.channel==='faction'));
    p.self.actions.push(wolfChat);p.self.chat.faction='write';assert.deepEqual(moveArgs(p,wolfChat,move),{text:'同意'});
    p.self.chat={game:'write'};assert.equal(moveArgs(p,wolfChat,move),null);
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
        assert.equal(moveArgs(p,withdraw,{...move,choice:'true'}),null);
        assert.deepEqual(moveArgs(p,withdraw,{...move,choice:'false'}),{standing:false});
    }
    p.room.current_game.vote.kind='exile';p.self.actions=[];assert.equal(moveArgs(p,withdraw,{...move,choice:'false'}),null);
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
    const firstSeen=new Map();
    const host={locator(selector){
        if(selector==='[data-outcome]')return {count:async()=>Number(settled),getAttribute:async()=>'victory'};
        return {getAttribute:async()=>{
            now+=300;
            const window=++polls===1 ? '10' : '11';
            if(!firstSeen.has(window))firstSeen.set(window,now);
            return window;
        }};
    }};
    const server={advance:async()=>{
        assert.ok(firstSeen.has('11') && now-firstSeen.get('11')>450,'the next window has had time to receive a model response');
        settled=true;
    }};
    assert.equal(await finishBoard(host,server,{lastActivity:0}),'victory');
});

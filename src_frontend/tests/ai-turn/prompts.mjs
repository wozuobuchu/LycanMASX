import assert from 'node:assert/strict';
import test from 'node:test';
import { roles, skills } from '../../src/data/catalog.ts';
import { player, inspect, decision, mockDecisionRequest } from './fixtures.mjs';

function captureTools(t) {
    let wire;
    const request = mockDecisionRequest(t, body => wire = body);
    const description = name => wire.tools.find(t=>t.function.name===name).function.description;
    return {request,description};
}

test('ballots use the whole public speaking round and distinguish silence from gaps in all languages',async t=>{
    const {request,description}=captureTools(t);
    const p=player([{action:'vote',candidates:[0,3,null]}]), board=p.room.current_game;
    const rows=[];
    const push=(event,stream='public')=>rows.push({stream,event:{seq:String(rows.length+1),...event}});
    const open=(window_id,phase,speaker=null)=>push({event:'window_opened',window_id,phase,speaker,day:board.day,night:board.night});
    const speak=(window_id,seat)=>push({event:'chat',window_id,seat,channel:'game',text:'过'});
    Object.assign(board,{phase:'exile_vote',speaker:null,speech:null,vote:{kind:'exile',round:0}});
    board.configuration.deck.knight=1;
    open('1','speech_order');
    open('2','day_speech',8);
    speak('2',8);
    for(let i=0;i<55;i++)speak('2',8);
    open('3','death_skill');
    open('4','day_speech',8);
    open('5','day_speech',3);
    push({event:'chat',window_id:'5',seat:3,channel:'spectator',text:'旁观'});
    open('6','alchemy');
    open('7','last_words',3);
    speak('7',3);
    open('8','exile_vote');
    const privateChat={stream:'private',event:{seq:'1',event:'chat',channel:'faction',window_id:'5',seat:3,text:'私聊'}};
    for(const [language,expected] of [['zh-Hans',/本轮已发言：8 号。已空过：3 号。/],
            ['zh-Hant',/本輪已發言：8 號。已空過：3 號。/],['en',/abstain\. Spoke this round: #8\. Skipped #3\./],
            ['ja',/発言済み：.*8.*発言なし：.*3/]]){
        const view=await request(p,[...rows,privateChat],false,'',{language});
        assert.ok(view.history[0].omittedCount>0);
        assert.match(description('vote'),expected);
        assert.doesNotMatch(description('vote'),/私聊|旁观/);
    }
    await request(p,rows.filter(r=>r.event.channel!=='spectator'),true);
    assert.match(description('vote'),/记录不全/);
    assert.doesNotMatch(description('vote'),/已空过|无人空过/);
    await request(p,rows.slice(0,-1));
    assert.match(description('vote'),/记录不全/);
    await request(p,rows.map(r=>r.event.window_id==='8' ? {...r,event:{...r.event,day:board.day+1}} : r));
    assert.doesNotMatch(description('vote'),/已空过|无人空过|已发言/);
    rows.length=0;
    open('7','day_speech',3);
    speak('7',3);
    open('8','exile_vote');
    board.configuration.deck.knight=0;
    await request(p,rows,true);
    assert.match(description('vote'),/本轮已发言：3 号。空过情况记录不全。/);
    for(const [phase,speech,kind] of [['sheriff_vote','sheriff_speech','sheriff'],['tie_vote','tie_speech','sheriff'],
        ['tie_vote','tie_speech','exile'],['exile_vote','day_speech','exile']]){
        rows.length=0;
        Object.assign(board,{phase,vote:{kind,round:phase==='tie_vote'?1:0}});
        open('3',speech,9);
        open('4',phase);
        open('5',speech,1);
        speak('5',1);
        open('6',speech,3);
        open('8',phase);
        await request(p,rows);
        assert.match(description('vote'),/本轮已发言：1 号。已空过：3 号。/);
        assert.doesNotMatch(description('vote'),/9 号/);
    }
});

test('the shared task focuses on the current action and keeps invitations separate',async t=>{
    const request=mockDecisionRequest(t), p=player([decision('1'),decision('2')]);
    const invites=await request(p);
    assert.match(invites.task,/^根据本席掌握的信息，完成当前行动。如有邀请，按 decision_id 分别答复。 推理只剩约 20 秒，优先用现有证据行动。.*建议在 15 秒内决定.*调用对应工具/);
    assert.deepEqual(invites.options.map(a=>a.decision_id),['1','2']);
    p.room.current_game.phase='exile_vote';
    p.self.actions=[{action:'vote',candidates:[3,null]}];
    const ballot=await request(p);
    assert.match(ballot.task,/放逐投票.*公开票型.*私有证据/);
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
    const {request,description} = captureTools(t);
    const ordinary = {action:'use_skill', skill:'self_destruct', skill_instance_id:'3', candidates:[]};
    const carry = {action:'use_skill', skill:'self_destruct_attack', skill_instance_id:'19', candidates:[1,3]};
    const p = player([ordinary]);
    Object.assign(p.room.current_game, {phase:'day_speech', speaker:1, speech:{current:1, order:[1,3,2], index:0, next:3}});
    for (const role of ['werewolf','wolf_king','red_moon_apostle','white_wolf_king']) {
        Object.assign(p.self.current_game, {role, dealt_role:role, faction:2});
        if (role === 'white_wolf_king') p.self.actions = [ordinary,carry];
        const view = await request(p);
        const reminder = description(view.options.find(a => a.skill === ordinary.skill).tool);
        assert.match(reminder, /默认保留普通自爆.*具体证据.*狼队/);
        assert.match(reminder, /身份已暴露.*立即打断.*归票/);
        assert.match(reminder, /一般质疑.*单爆吞徽.*继续正常行动/);
        if (role === 'white_wolf_king') {
            const option = view.options.find(a => a.skill === carry.skill);
            assert.deepEqual(option.candidates, carry.candidates);
            assert.match(description(option.tool), /关键目标.*身份仍隐藏.*自爆带人.*targets/);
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
    assert.match(system,/windowRemainingMs.*requestsRemaining/);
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
    const {request,description} = captureTools(t);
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
        assert.match(description(view.options[0].tool), /夜里已有分工.*对外声称的身份/);
    }
    p.self.current_game.faction = 1;
    const good = await request(p);
    assert.doesNotMatch(JSON.stringify(good), /wolfTactics|悍跳|冲锋|倒钩|夜里已有分工/);
});

test('public wolf advice ends with the team objective while private context and public quotes remain available',async t=>{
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
    assert.doesNotMatch(description('faction_chat'),/帮狼队取胜/);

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
    assert.match(speech,/遗言.*即使你已自爆、翻牌或出局，遗言仍要帮狼队取胜。$/);
    for(const [language,ending] of [
        ['zh-Hant','即使你已自爆、翻牌或出局，遺言仍要幫狼隊取勝。'],
        ['en','Even if revealed, exploded or eliminated, use last words to help wolves win.'],
        ['ja','自爆、公開、脱落後の遺言も狼の勝利のために使う。'],
    ]){
        await request(wolf,[night,reveal],false,'',{provider:'qwen',language,notes});
        assert.ok(description('speak').endsWith(ending),language);
    }

    const good=player([speak]);
    good.self.chat={game:'write'};
    good.room.window_id='15';
    Object.assign(good.room.current_game,{phase:'day_speech',window_id:'15',day:2,speaker:2,speech:{current:2,order:[2,4],index:0,next:4}});
    const claim={stream:'public',event:{event:'chat',seq:'11',window_id:'8',channel:'game',seat:5,text:'我怀疑4号。'}};
    const goodView=await request(good,[reveal,claim]);
    assert.equal(goodView.history.find(h=>h.source==='public').recent.at(-1).text,claim.event.text);
    assert.match(wire.messages.find(m=>m.role==='system').content,/引用他人发言时，说清座号/);
    assert.doesNotMatch(description('speak'),/帮狼队取胜/);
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
    assert.deepEqual(other.history[0].recent,[{...bonus,period:null}]);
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
    assert.deepEqual(before.recalled.map(row=>row.event),rows.map(row=>({...row.event,period:'night/1'})));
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
    assert.deepEqual((await request(p)).private.skills.map(s=>[s.skill,s.source]),
        [['shoot',hand.skills[1].source],['protect',hand.skills[0].source]]);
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
    const {request,description}=captureTools(t);
    const p=player([{action:'game_chat',channel:'game'},{action:'end_speech'}]);
    const board=p.room.current_game;
    p.self.chat={game:'write'};
    p.self.current_game.seat=0;
    Object.assign(board,{phase:'day_speech',speaker:0,sheriff:0});
    async function speechTask(order, rows=[], gap=false) {
        const index=order.indexOf(0);
        board.speech={order,index,current:0,next:order[index+1] ?? null};
        await request(p,rows,gap);
        assert.doesNotMatch(description('end_speak'),/归票/);
        return description('speak');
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
    assert.match(middle,/已空过：4 号。后续可发言：2 号、3 号。说清你目前的判断和一条关键依据。后续计划是否公开，由你自己决定。全桌都听得到。考虑伪装和争取信任/);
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
    const {request,description} = captureTools(t);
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
        await request(p,rows);
        return description('speak');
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

test('a guarded explosion preserves earlier campaign and runoff turns without guessing missing speech',async t=>{
    const {request,description}=captureTools(t);
    const p=player(), board=p.room.current_game;
    board.configuration.deck.awakened_guard=1;
    const open=(window_id,phase,speaker=null)=>({event:'window_opened',window_id,day:1,night:1,phase,speaker});
    const rows=events=>events.map((event,i)=>({stream:'public',event:{seq:String(i+1),...event}}));
    for(const [phase,vote] of [['sheriff_speech','sheriff_vote'],['tie_speech','tie_vote']]) {
        const runoff=phase==='tie_speech';
        Object.assign(board,{phase,day:1,night:1,speaker:2,window_id:'8',speech:{current:2,order:[2,3],index:0,next:3},
            vote:runoff ? {kind:'sheriff',round:1,candidates:[1,2,3]} : null});
        p.self.actions=[{action:'game_chat',channel:'game'},{action:'end_speech'}];
        p.self.chat.game='write';
        const campaign=[open('4',phase,0),open('5',runoff?'sheriff_vote':'sheriff_signup'),open('6',phase,1),
            {event:'chat',channel:'game',window_id:'6',seat:1,text:'先说我的看法。'},open('7',phase,2),
            {event:'chat',channel:'game',window_id:'7',seat:2,text:'我也参选。'},
            {event:'public_skill_used',skill:'self_destruct',window_id:'7',actor:4,targets:[]},
            {event:'card_revealed',seat:4,role:'werewolf'},open('8',phase,2)];
        await request(p,rows(campaign));
        assert.match(description('speak'),/本轮发言顺序为 1 号 → 2 号 → 3 号。你是第 2 位，共 3 位。无人空过。后续可发言：3 号。/);
        await request(p,rows(campaign).slice(-1),true);
        assert.match(description('speak'),/当前可见发言顺序.*空过情况记录不全/);

        Object.assign(board,{phase:vote,speaker:null,window_id:'10',speech:null,
            vote:{kind:'sheriff',round:runoff?1:0,candidates:[1,2,3]}});
        p.self.actions=[{action:'vote',candidates:[1,2,3,null]}];
        p.self.chat.game='read';
        const ballot=rows([...campaign,open('9',phase,3),
            {event:'chat',channel:'game',window_id:'9',seat:3,text:'过'},open('10',vote)]);
        await request(p,ballot);
        assert.match(description('vote'),/本轮已发言：1 号、2 号、3 号。无人空过/);
        await request(p,ballot.slice(-4),true);
        assert.match(description('vote'),/本轮已发言：3 号。空过情况记录不全/);
        assert.doesNotMatch(description('vote'),/已空过|无人空过/);
    }
});

test('speech requests include the public native skills of the active deck on every turn',async t=>{
    const request=mockDecisionRequest(t);
    const p=player([{action:'game_chat',channel:'game'}]);
    p.self.chat={game:'write'};
    const board=p.room.current_game;
    board.configuration.deck={seer:1,werewolf:2,wolf_king:1,villager:3,witch:0};
    const first=await request(p);
    const guide=first.deckGuide;
    assert.deepEqual(Object.keys(guide.roles),['villager','werewolf','seer','wolf_king']);
    assert.deepEqual(guide.roles.wolf_king,{name:'狼王',initialFaction:2,brief:roles.wolf_king.brief,
        nativeSkills:['wolf_attack','self_destruct','shoot']});
    assert.deepEqual(guide.roles.villager.nativeSkills,[]);
    assert.deepEqual(Object.keys(guide.skills),['wolf_attack','self_destruct','inspect_alignment','shoot']);
    for (const [id,description] of Object.entries(guide.skills)) assert.ok(description.includes(skills[id].brief));

    p.self.current_game.skills=[{skill:'poison',remaining:1,source:{origin:'granted'}}];
    board.window_id='9';
    const next=await request(p);
    assert.deepEqual(next.deckGuide,guide);
    assert.equal(next.private.skills[0].rule,skills.poison.effect);

    board.configuration.deck={villager:4,witch:1,werewolf:2};
    const custom=(await request(p)).deckGuide;
    assert.deepEqual(Object.keys(custom.roles),['villager','werewolf','witch']);
    assert.deepEqual(Object.keys(custom.skills),['wolf_attack','self_destruct','antidote','poison']);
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
    assert.deepEqual(input.private.skills.map(s=>s.rule),[skills.poison.effect,skills.protect.effect]);
    assert.deepEqual(input.private.skills.map(s=>s.remaining),[1,null]);
});

test('the provider receives instructions to batch separate recall queries and act on their results',async t=>{
    let wire;
    const request=mockDecisionRequest(t,body=>wire=body);
    const p=player([{action:'vote',candidates:[1,null]}]);
    await request(p,[],false,'',{localActions:[{action:'recall'}]});
    const system=wire.messages.find(m=>m.role==='system').content;
    assert.match(system,/recallLog\.calls/);
    assert.match(system,/可能改变行动.*同一回复中一次性提交全部必要的 recall.*每个查询各调用一次/);
    assert.match(system,/feedback\.steps.*value.*recallEvidence.*收到结果后优先行动.*反复回查.*超时/);
    assert.match(system,/空结果只表示可见范围内无匹配.*开窗不代表实际发言/);
    assert.match(system,/requestsRemaining.*上限.*无需用完/);
    assert.match(system,/笔记与回查先执行/);
    assert.match(wire.tools.find(t=>t.function.name==='recall').function.description,/可选.*同一回复中分别调用 recall.*每次查询至少指定一个筛选条件/);
});

test('deck, native skills, skill instances and choices follow the enum without mutating the wire snapshot',()=>{
    const key='18446744073709551615';
    const p=player([['crow_curse','7'],['wolf_attack',key],['crow_curse','4']].map(([skill,skill_instance_id])=>
        ({action:'use_skill',skill,skill_instance_id,selected_skills:['crow_curse','shoot','wolf_attack']})));
    p.self.current_game.skills=p.self.actions;
    p.room.current_game.configuration.deck={crow:1,seer:1,villager:3,werewolf:2};
    const original=structuredClone(p);
    const view=inspect(p);
    const roleKeys=['villager','werewolf','seer','crow'];
    assert.deepEqual(Object.keys(view.configuration.deck),roleKeys);
    assert.deepEqual(Object.keys(view.deckGuide.roles),roleKeys);
    assert.deepEqual(Object.keys(view.deckGuide.skills),['wolf_attack','self_destruct','inspect_alignment','crow_curse']);
    for (const items of [view.private.skills,view.options])
        assert.deepEqual(items.map(s=>s.skill_instance_id),[key,'7','4']);
    assert.deepEqual(view.options[0].selected_skills,['wolf_attack','shoot','crow_curse']);
    assert.ok(!JSON.stringify(view).includes('enumId'));
    assert.deepEqual(p,original);
});

test('the first pack request and follow-ups ask for an immediate vote regardless of visible peer input',async t=>{
    const attack={action:'use_skill',skill:'wolf_attack',skill_instance_id:'7',candidates:[0,1,2,3],min_targets:1,max_targets:1};
    const p=player([attack,{action:'game_chat',channel:'faction'},{action:'pass'}]);
    Object.assign(p.room.current_game,{phase:'night_actions',night_step:'wolves'});
    Object.assign(p.self.current_game,{faction:2,role:'werewolf',mutual_wolves:[3,4,5]});
    p.self.chat.faction='write';
    const peer={event:'chat',sender:'33',seat:3,window_id:'8',channel:'faction',seq:'1',text:'今晚先看一号。'};
    const row=overrides=>({stream:'private',event:{...peer,...overrides}});
    const {request,description}=captureTools(t);
    const check=async (rows,votes)=>{
        p.self.current_game.wolf_attack_votes=votes;
        const view=await request(p,rows,false,'',{localActions:[{action:'wait'},{action:'recall'}]});
        assert.equal(view.options.find(a=>a.skill==='wolf_attack').task,undefined);
        assert.match(view.task,/本次回复.*use_skill_7 投刀.*targets.*不要先回查.*wait/);
        assert.match(view.task,/弃刀有明确战术收益.*pass.*剩余可选技能/);
        assert.doesNotMatch(view.task,/队友已表态|前 \d+ 秒|补查|检查各实例/);
        assert.deepEqual(view.private.wolf_attack_votes,votes);
        const vote=description('use_skill_7');
        assert.match(vote,/本次回复中投刀.*不要调用 wait/);
        assert.match(vote,/wolf_attack_votes.*票数最多.*并列/);
        assert.match(vote,/0 是座号.*null 是弃刀/);
        assert.match(vote,/本窗明确提议.*自行选人/);
        assert.match(description('faction_chat'),/投刀的同一回复.*简短狼聊/);
        assert.doesNotMatch(description('faction_chat'),/追问|分工/);
        assert.equal(view.referencePlay,undefined);
        assert.equal(view.wolfTactics,undefined);
        for(const tool of ['wait','pass','recall']) assert.ok(description(tool));
    };
    await check([],[]);
    await check([row({window_id:'7'}),row({sender:'22',seat:2,seq:'2'}),row({channel:'collaboration',seq:'3'})],[]);
    await check([row({})],[]);
    await check([], [{seat:3,target:1}]);
    await check([], [{seat:3,target:null}]);
    await check([], [{seat:3,target:0},{seat:4,target:1}]);
    await check([], [{seat:3,target:0},{seat:4,target:1},{seat:5,target:0}]);
    const history=[row({}),...Array.from({length:50},(_,i)=>row({sender:'22',seat:2,seq:String(i+2)}))];
    await check(history,[]);
    p.self.actions.shift();
    const chatOnly=await request(p,history);
    assert.doesNotMatch(chatOnly.task,/投刀/);
    assert.match(description('faction_chat'),/白天.*分工/);
});

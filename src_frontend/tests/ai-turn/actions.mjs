import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { opportunityKey, watchRoom, summarizeModelDecisions } from '../hosted-room.mjs';
import { awaitBoard, boardReport } from '../ai-board-report.mjs';
import { verifyElection } from '../election-evidence.mjs';
import { actionsFor, moveArgs } from '../../src/ai/action-adapter.ts';
import { automaticMove } from '../../src/ai/automatic-move.ts';
import { decisionPrompt, parseToolInput } from '../../src/ai/tool-input.ts';
import { decisionBasis, relevantChat } from '../../src/ai/context/basis.ts';
import { player, inspect, decision, chat, ballotCall } from './fixtures.mjs';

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
    for(const name of ['dream','choose_idol','awakened_dream','convert_neighbor']){
        const required={...skill,skill:name};
        assert.ok(required.candidates.includes(use('night_actions',[required]).args.targets[0]));
        p.self.actions=[{...required,candidates:[1]}];
        assert.equal(automaticMove(p,[required])?.args.targets[0],undefined);
        assert.deepEqual(automaticMove(p,actionsFor(p)).args,{targets:[1]});
    }
    const invites=[decision('21'),decision('22')];
    for (const phase of ['duel_pursuit','induced_explosion','dream_execution'])
        assert.deepEqual(use(phase,invites).args,{choice:'reject',targets:[]});
    for(const id of ['21','22']){
        const reply=use('collaboration',invites);
        assert.equal(reply.action.decision_id,id);
        assert.deepEqual(reply.args,{choice:'reject',targets:[]});
        invites.shift();
    }
    assert.deepEqual(use('speech_order',[{...decision('9'),min_targets:0,choices:['clockwise','counterclockwise']}]).args,{choice:'clockwise',targets:[]});
    assert.equal(use('sheriff_speech',[chat('21'),{...skill,skill:'self_destruct'}]),undefined);
});

test('awakening decisions use only the current private offer and its report',()=>{
    const reply=decision('31'),pair=player([reply]),board=pair.room.current_game,hand=pair.self.current_game;
    for (const [phase,hint] of [['induced_explosion',/不翻牌自爆/],['duel_pursuit',/收剑/]]) {
        board.phase=phase;
        const current=inspect(pair).options[0];
        assert.match(current.task,hint);
        assert.equal(current.tool,'reply_31');
        assert.equal(current.source,undefined);
        assert.equal(current.skill_instance_id,undefined);
        assert.deepEqual(moveArgs(pair,reply,{choice:'accept',targets:[3]}),{choice:'accept',targets:[3]});
        assert.equal(moveArgs(pair,reply,{choice:'accept',targets:[2]}),null);
        assert.equal(moveArgs(pair,reply,{choice:'reject',targets:[3]}),null);
    }
    board.phase='dream_execution';
    Object.assign(reply,{min_targets:0,max_targets:0,candidates:[]});
    hand.knowledge=[{kind:'dream_activity',target:1,acted:true,window_id:'7'}];
    assert.doesNotMatch(inspect(pair).options[0].task,/有行动/);
    hand.knowledge.push({kind:'dream_activity',target:0,acted:false,window_id:'8'});
    assert.match(inspect(pair).options[0].task,/原选 0 号.*实际梦游者.*未行动.*处决/);
    assert.deepEqual(moveArgs(pair,reply,{choice:'accept'}),{choice:'accept',targets:[]});
    assert.equal(moveArgs(pair,reply,{choice:'accept',targets:[0]}),null);
});

test('pursuit only offers sheathing when the last candidate leaves the window',()=>{
    const reply=decision('31'), pair=player([reply]);
    pair.room.current_game.phase='duel_pursuit';
    const tool=()=>decisionPrompt(JSON.stringify(inspect(pair))).definitions.get('reply_31');
    assert.match(tool().description,/accept/);
    Object.assign(reply,{choices:['reject'],candidates:[],min_targets:0,max_targets:0});
    const remaining=tool();
    assert.doesNotMatch(remaining.description,/accept|选择另一名/);
    assert.match(remaining.description,/收剑/);
    assert.match(remaining.description,/reject/);
    assert.equal(parseToolInput(remaining,{choice:'accept'}).invalid,true);
    const result=parseToolInput(remaining,{choice:'reject'});
    assert.ok(!result.invalid);
    assert.deepEqual(moveArgs(pair,reply,result.args),{choice:'reject',targets:[]});
});

test('conversion overrides the original role advice and goal while preserving live skills only',()=>{
    const pair=player(),hand=pair.self.current_game;
    Object.assign(hand,{role:'lonely_maiden',dealt_role:'lonely_maiden',faction:2,idol:0,knowledge:[{kind:'converted'}],
        skills:[{skill:'choose_idol',skill_instance_id:'4'}]});
    const current=inspect(pair);
    assert.match(current.roleRule,/狼队/);
    assert.match(current.objective,/消灭/);
    assert.equal(current.referencePlay,undefined);
    assert.deepEqual(current.private.skills.map(s=>s.skill),['choose_idol']);
    hand.skills=[{skill:'wolf_attack',skill_instance_id:'5'}];
    assert.deepEqual(inspect(pair).private.skills.map(s=>s.skill),['wolf_attack']);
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

test('board evidence separates sockets sharing request IDs and waits for late receipts after victory',async ()=>{
    const context=new EventEmitter(),page=new EventEmitter();
    const trace=watchRoom(context);
    context.emit('page',page);
    const submit=seat=>{
        const socket=new EventEmitter();
        page.emit('websocket',socket);
        const receive=m=>socket.emit('framereceived',{payload:JSON.stringify(m)});
        const stamp={room_id:'0',game_id:'1',window_id:'8',version:'10',public_seq:'9'};
        for (const version of ['10','11']) {
            receive({...stamp,version,event:'room_snapshot',current_game:{phase:'exile_vote'}});
            receive({...stamp,version,event:'private_snapshot',current_game:{seat},actions:[{action:'vote'}]});
        }
        const data={game_id:'1',window_id:'8',action:'vote',sequence:'1',target:2};
        socket.emit('framesent',{payload:JSON.stringify({request_id:'7',data})});
        return receive;
    };
    const first=submit(0), second=submit(1);
    second({request_id:'7',ok:false,error:'stale_window'});
    const interim=boardReport(trace,2,{});
    assert.deepEqual(interim.pending.map(r=>r.seat),[0]);
    assert.deepEqual(interim.unsettled,[0,1]);
    assert.deepEqual(interim.unmatched.map(r=>r.seat),[0,1]);
    assert.deepEqual(interim.rejections.map(r=>[r.seat,r.window_id,r.error]),[[1,'8','stale_window']]);
    assert.ok(!JSON.stringify(interim).includes('target'));
    const settle=(receive,seat)=>{
        const stamp={room_id:'0',game_id:'1',window_id:'9',version:'12',public_seq:'10'};
        receive({...stamp,event:'room_snapshot'});
        receive({...stamp,event:'private_snapshot',last_result:{seat},actions:[]});
    };
    settle(second,1);
    const host={locator:()=>({getAttribute:async()=>'victory'})};
    const done=awaitBoard(host,trace,2);
    setImmediate(()=>{settle(first,0);first({request_id:'7',ok:true});});
    assert.equal(await done,'victory');
    const report=boardReport(trace,2,{});
    assert.deepEqual(report.pending,[]);
    assert.deepEqual(report.unsettled,[]);
    assert.deepEqual(report.unmatched.map(r=>[r.seat,r.action]),[[1,'vote']]);
    assert.equal(report.metrics[0].onTimeRate,1);
    assert.equal(report.metrics[1].onTimeRate,0);
    assert.equal(report.metrics[1].serverRejections,1);
});

test('a receipt cannot satisfy a different deal, window or decision on the same seat',()=>{
    const request={game_id:'1',seat:0,window_id:'8',action:'decision',decision_id:'1'};
    const tasks=[request,{...request,game_id:'2'},{...request,window_id:'9'},{...request,decision_id:'2'}];
    const trace={offered:new Map(tasks.map(task=>[opportunityKey(task),task])),accepted:[request],
        rejected:[],pending:new Set(),settled:new Set([0])};
    const report=boardReport(trace,1,{});
    assert.equal(report.metrics[0].offeredTurns,4);
    assert.equal(report.metrics[0].onTimeTurns,1);
    assert.deepEqual(report.unmatched,tasks.slice(1));
});

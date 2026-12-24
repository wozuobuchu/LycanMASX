import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { finishBoard, watchRoom, summarizeModelDecisions } from '../hosted-room.mjs';
import { verifyElection } from '../election-evidence.mjs';
import { actionsFor, moveArgs } from '../../src/ai/action-adapter.ts';
import { automaticMove } from '../../src/ai/automatic-move.ts';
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

import assert from 'node:assert/strict';
import test from 'node:test';
import { player, ballotCall, decision } from './ai-turn/fixtures.mjs';
import { SpeechPreference, speechOrder } from '../src/ai/speech-direction.ts';
import { automaticMove } from '../src/ai/automatic-move.ts';
import { GameMemory } from '../src/ai/game-memory.ts';
import { WindowState } from '../src/ai/seat-state.ts';
import { checkpoint, recoverProgress, restoreMemory, restoreWindow } from '../src/ai/decision-recovery.ts';
import { DecisionRunner } from '../src/ai/decision-runner.ts';
import { roundOutcome } from '../src/ai/decision-feedback.ts';
import { actionMenu, continuesDecision } from '../src/ai/action-menu.ts';
import { startBatch } from '../src/ai/batch.ts';
import { parseToolInput, toolInput } from '../src/ai/tool-input.ts';

const setter = (direction,index=0) => ({id:String(index),index,batchId:'turn',tool:'set_speech_direction',args:{direction}});

test('preselection belongs to the host, survives handovers, and never authorizes patrol or another seat',()=>{
    const pair=player(), board=pair.room.current_game, speech=new SpeechPreference();
    assert.equal(speech.direction,'clockwise');
    assert.equal(speech.offer(pair),undefined);
    board.configuration.rules.sheriff=true;
    assert.equal(speech.offer(pair).direction,'clockwise');
    const definition=toolInput(speech.offer(pair));
    assert.ok(parseToolInput(definition,{direction:'left'},false).error);
    assert.equal(parseToolInput(definition,{direction:'counterclockwise'},false).error,undefined);
    speech.set('counterclockwise');
    assert.equal(speech.set('left'),false);
    const memory=new GameMemory('seat',undefined,speech);
    const saved=checkpoint(memory,new WindowState('8'));
    const restored=restoreMemory('seat',JSON.parse(JSON.stringify(saved)));
    assert.equal(restored.speech.direction,'counterclockwise');
    assert.equal(restoreMemory('next game',undefined,undefined,{speech}).speech.direction,'counterclockwise');
    assert.equal(restoreMemory('other seat',undefined).speech.direction,'clockwise');
    assert.equal(restoreMemory('invalid',{direction:'left'}).speech.direction,'clockwise');
    const order={...decision('7'),choices:['clockwise','counterclockwise'],min_targets:0,max_targets:0,candidates:[]};
    pair.self.actions=[order];
    board.phase='speech_order';
    board.sheriff=3;
    assert.equal(speechOrder(pair,[order]),undefined);
    assert.equal(speech.offer(pair),undefined);
    board.sheriff=2;
    for(const day of [2,3]){
        board.day=day;
        assert.equal(speechOrder(pair,[order]),order);
        assert.deepEqual(automaticMove(pair,[order],memory.language,speech.direction).args,{choice:'counterclockwise',targets:[]});
    }
    order.choices=['clockwise'];
    assert.equal(automaticMove(pair,[order],memory.language,speech.direction),undefined);
    board.phase='death_skill';
    order.skill='patrol';
    order.choices=['clockwise','counterclockwise','reject'];
    assert.equal(speechOrder(pair,[order]),undefined);
    assert.equal(automaticMove(pair,[order],memory.language,speech.direction).args.choice,'reject');
});

test('preference runs before voting, remains local and ignores stale or invalid calls',async()=>{
    const vote={action:'vote',candidates:[3,null]}, pair=player([vote]);
    const board=pair.room.current_game;
    board.phase='exile_vote';
    board.configuration.rules.sheriff=true;
    const memory=new GameMemory(''), state=new WindowState('8');
    const sent=[];
    const session={client:{},pair,online:true,deadline:performance.now()+60000,history:[],queue:{
        receiptFor:()=>undefined,
        submitTracked(action,args){
            sent.push([action.action,args,memory.speech.direction]);
            return {finished:Promise.resolve(true),receipt:()=>({state:'accepted',id:'11',sequence:'1'})};
        }
    }};
    const offered=[vote,memory.speech.offer(pair)];
    const execute=async (calls,replaced=false)=>{
        const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
        return (await runner.execute(startBatch('8',calls,offered),undefined,replaced)).steps;
    };
    const steps=await execute([{...ballotCall,batchId:'turn'},setter('clockwise',1),setter('counterclockwise',2),setter('bad',3)]);
    assert.deepEqual(steps.map(s=>s.state),['success','success','failed','success']);
    assert.deepEqual(sent,[['vote',{target:3},'counterclockwise']]);
    assert.deepEqual(actionMenu(pair,session,memory,state),[]);
    assert.equal(roundOutcome(steps),'success');
    assert.equal(roundOutcome(steps.slice(0,1)),'incomplete');
    assert.equal(roundOutcome(steps.slice(0,1),true),'failed');
    memory.feedback={window:'8',steps:steps.slice(2,3)};
    assert.equal(continuesDecision(memory,state),false);
    assert.equal((await execute([setter('clockwise')],true))[0].state,'expired');
    board.configuration.rules.sheriff=false;
    assert.equal((await execute([setter('clockwise')]))[0].state,'expired');
    assert.equal(memory.speech.direction,'counterclockwise');
});

test('restoring the sheriff at the request cap rechecks unsent orders and never resends an uncertain write',async()=>{
    const order={...decision('7'),choices:['clockwise','counterclockwise'],min_targets:0,max_targets:0,candidates:[]};
    const pair=player([order]), board=pair.room.current_game;
    board.sheriff=2;
    board.phase='speech_order';
    board.configuration.rules.sheriff=true;
    for(const phase of ['ready','wire','settled','rejected']){
        const memory=new GameMemory(''), state=new WindowState('8');
        memory.speech.set('counterclockwise');
        state.attempts=10;
        state.pendingBatch=startBatch('8',[{id:'legacy',batchId:'old',index:0,tool:'reply_7',args:{choice:'clockwise'}}],[order]);
        if(phase==='settled') {
            const [call]=state.pendingBatch.remaining.splice(0);
            state.pendingBatch.completed.push({...call,state:'unconfirmed'});
        } else state.pendingBatch.phase=phase==='rejected'?'wire':phase;
        const saved=JSON.parse(JSON.stringify(checkpoint(memory,state)));
        const game=restoreMemory('',saved), window=restoreWindow('8',saved,[]);
        const sent=[];
        const session={client:{},pair,online:true,deadline:performance.now()+60000,history:[],queue:{
            receiptFor:()=>undefined,
            submitTracked(action,args){
                sent.push([action.decision_id,args.choice]);
                return {finished:Promise.resolve(true),receipt:()=>({state:'accepted',id:'11',sequence:'1'})};
            }
        }};
        const runner=new DecisionRunner(session,game,window,pair,[],()=>true,()=>{});
        const rejected=phase==='rejected';
        const restored=recoverProgress(window,rejected ? {window:'8',step:{batchId:'old',index:0},
            action:order,state:'failed',code:'wrong_phase',id:'11'} : undefined);
        await runner.execute(restored.batch,restored,false);
        assert.deepEqual(sent,phase==='ready'?[['7','counterclockwise']]:[]);
        assert.deepEqual(actionMenu(pair,session,game,window),rejected?[order]:[]);
        const settled=JSON.parse(JSON.stringify(checkpoint(game,window)));
        assert.equal(settled.pendingBatch,undefined);
        const again=restoreWindow('8',settled,[]);
        assert.deepEqual(actionMenu(pair,session,game,again),rejected?[order]:[]);
        assert.deepEqual(actionMenu(pair,session,game,restoreWindow('9',settled,[])),[order]);
        const replacement={...order,decision_id:'8'};
        assert.deepEqual(actionMenu({...pair,self:{...pair.self,actions:[replacement]}},session,game,again),[replacement]);
    }
});

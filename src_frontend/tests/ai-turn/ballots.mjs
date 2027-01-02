import assert from 'node:assert/strict';
import test from 'node:test';
import { languages } from '../../src/i18n/index.ts';
import { systemPrompt } from '../../src/ai/prompt/system.ts';
import { observation } from '../../src/ai/turn.ts';
import { player } from './fixtures.mjs';

const open=(window_id,day,phase)=>({event:'window_opened',window_id,day,night:day,phase});
const skill=(window_id,skill,actor=0)=>({event:'public_skill_used',window_id,skill,actor});
const result=(window_id,kind,round,result,seats)=>({event:'vote_result',window_id,kind,round,result,seats});
const ballot=(window_id,kind,round=0)=>({event:'ballots',window_id,kind,round,votes:[
    {seat:1,target:0,submission:'cast',weight:3},{seat:0,target:1,submission:'cast',weight:2},
    {seat:2,target:5,submission:'abstained',weight:2},{seat:3,target:null,submission:'pending',weight:2},
]});
function summary(events,{gap=false,publicBallots=true,privateEvents=[]}={}){
    const pair=player();
    pair.room.current_game.configuration.rules.public_ballots=publicBallots;
    const rows=(list,stream)=>list.map((event,i)=>({stream,event:{seq:String(i+1),...event}}));
    return JSON.parse(observation({pair,actions:[{action:'pass'}],rows:[...rows(events,'public'),...rows(privateEvents,'private')],
        notes:[{text:'投给 5 号'}],gap,remaining:65000,feedback:null,recall:''})).ballotHistory;
}

test('summary uses public votes before clipping, separates elections, PK and days, and keeps zero seats',()=>{
    const events=[
        open('3',1,'sheriff_vote'),ballot('3','sheriff'),result('3','sheriff',0,'elected',[1]),
        open('6',1,'exile_vote'),open('7',1,'before_exile'),ballot('6','exile'),
        {event:'crow_votes_added',window_id:'6',round:0,target:0,extra_votes:1},
        result('6','exile',0,'pk',[0,1]),open('9',1,'tie_speech'),skill('9','duel'),open('13',1,'tie_speech'),
        open('14',1,'tie_vote'),ballot('14','exile',1),result('14','exile',1,'exile_selected',[0]),
        open('21',2,'day_speech'),{event:'chat',window_id:'21',text:'我投给 5 号'},skill('21','self_destruct',11),
        {event:'death',seat:11},...Array.from({length:52},()=>({event:'death'})),
    ];
    const info=summary(events,{privateEvents:[ballot('7','exile'),skill('7','self_destruct')]});
    assert.deepEqual(info.ballots.map(b=>[b.day,b.window,b.kind,b.round,b.result]),[
        [1,'3','sheriff',0,'elected'],[1,'6','exile',0,'pk'],[1,'14','exile',1,'exile_selected']]);
    const first=info.ballots[1];
    assert.deepEqual(first.cast,[{seat:1,target:0,weight:3},{seat:0,target:1,weight:2}]);
    assert.deepEqual(first.abstained,[2]);
    assert.deepEqual(first.pending,[3]);
    assert.deepEqual(first.crow,[{target:0,extra_votes:1}]);
    assert.deepEqual(info.interruptions,[
        {day:1,window:'9',phase:'tie_speech',skill:'duel',actor:0},
        {day:2,window:'21',phase:'day_speech',skill:'self_destruct',actor:11,noExileVote:true}]);
    const dark=summary(events,{publicBallots:false});
    assert.deepEqual(dark.ballots[1],{day:1,window:'6',kind:'exile',round:0,
        crow:[{target:0,extra_votes:1}],result:'pk',seats:[0,1]});
    for(const language of languages)assert.match(systemPrompt(language),/recentEvents.*ballotHistory.*noExileVote/);
});

test('a restart voids the previous vote and a PK interruption preserves the first effective ballot',()=>{
    const base=[open('1',2,'exile_vote'),open('2',2,'before_exile'),skill('2','restart_vote'),open('3',2,'day_speech')];
    const info=summary([...base,open('4',2,'exile_vote'),ballot('4','exile'),result('4','exile',0,'pk',[0,1]),
        open('5',2,'tie_speech'),skill('5','self_destruct_attack')]);
    assert.equal(info.ballots.length,1);
    assert.equal(info.ballots[0].revote,true);
    assert.equal(info.ballots[0].window,'4');
    assert.equal(info.interruptions[0].voidedWindow,'1');
    assert.equal(info.interruptions[1].noExileVote,undefined);
    assert.equal(summary([...base,skill('3','self_destruct')]).interruptions[1].noExileVote,undefined);
});

test('only an uninterrupted public record of ordinary day speech supports a skipped exile vote',()=>{
    const explosion=skill('4','self_destruct_attack');
    const start=open('4',3,'day_speech');
    assert.equal(summary([start,explosion,{event:'death',seat:0}]).interruptions[0].noExileVote,true);
    assert.equal(summary([start,explosion]).interruptions[0].noExileVote,undefined);
    assert.equal(summary([start,explosion,{event:'death',seat:3},open('5',3,'day_speech'),
        {event:'death',seat:0}]).interruptions[0].noExileVote,undefined);
    for(const info of [summary([start,explosion],{gap:true}),summary([explosion]),
        summary([{...start,seq:'9'},{...explosion,seq:'10'}]),summary([start,{...explosion,seq:'3'}]),
        summary([start,open('5',3,'day_speech'),explosion]),summary([open('4',3,'sheriff_speech'),explosion]),
        summary([start,skill('4','duel')])])assert.equal(info.interruptions[0].noExileVote,undefined);
    const missed=summary([result('2','exile',0,'no_exile',[])]);
    assert.equal(missed.ballots[0].day,null);
    assert.equal(missed.ballots[0].cast,undefined);
    assert.equal(summary([start,{event:'chat',text:'我会投给 0 号'}],{privateEvents:[explosion]}),undefined);
});

test('an anonymous invitation, protected explosion and pursuit keep their own ruling windows',()=>{
    const before=[open('2',2,'day_speech'),{event:'explosion_invitation',window_id:'2',target:0},
        open('3',2,'induced_explosion'),{event:'induced_explosion',window_id:'3',actor:0,target:7}];
    const history=summary([...before,{event:'death',seat:7},open('4',2,'day_speech'),skill('4','awakened_duel'),
        open('5',2,'duel_pursuit'),skill('5','awakened_duel')]);
    assert.deepEqual(history.interruptions,[
        {day:2,window:'2',phase:'day_speech',skill:'induce_explosion',target:0},
        {day:2,window:'3',phase:'induced_explosion',skill:'induced_explosion',actor:0,target:7},
        {day:2,window:'4',phase:'day_speech',skill:'awakened_duel',actor:0},
        {day:2,window:'5',phase:'duel_pursuit',skill:'awakened_duel',actor:0},
    ]);
    assert.equal(summary([...before,{event:'death',seat:0}]).interruptions[1].noExileVote,true);
    for (const gap of [true,false]) {
        const partial=summary([before.at(-1),{event:'death',seat:0}],{gap});
        assert.deepEqual(partial.interruptions,[{day:null,window:'3',skill:'induced_explosion',actor:0,target:7}]);
        assert.equal(partial.incomplete,true);
    }
});

test('continuous numbering alone cannot rule out an earlier vote when an opening is missing or ambiguous',()=>{
    const speech=open('4',3,'day_speech'), explosion=skill('4','self_destruct');
    const restart=summary([open('2',3,'before_exile'),skill('2','restart_vote'),speech,explosion]);
    assert.equal(restart.interruptions[0].voidedWindow,undefined);
    assert.equal(restart.interruptions[1].noExileVote,undefined);
    for(const history of [[result('1','exile',0,'pk',[0,1]),speech],
        [skill('2','restart_vote'),speech],[{...open('1',3,'exile_vote'),night:undefined},speech],
        [open('4',2,'day_speech'),speech],[open('4',0,'day_speech')]]){
        const info=summary([...history,explosion]);
        assert.equal(info.interruptions.at(-1).noExileVote,undefined);
        assert.equal(info.incomplete,true);
    }
});

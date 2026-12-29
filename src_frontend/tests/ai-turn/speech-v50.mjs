import assert from 'node:assert/strict';
import test from 'node:test';
import { languages } from '../../src/i18n/index.ts';
import { promptTranslator as translator } from '../../src/i18n/prompts.ts';
import { observation } from '../../src/ai/turn.ts';
import { decisionPrompt } from '../../src/ai/tool-input.ts';
import { recordRecalls } from '../../src/ai/context/recall-log.ts';
import { checkpoint, restoreWindow } from '../../src/ai/decision-recovery.ts';
import { DecisionRunner } from '../../src/ai/decision-runner.ts';
import { requestDecision } from '../../src/ai/seat/decision.ts';
import { GameMemory } from '../../src/ai/game-memory.ts';
import { WindowState } from '../../src/ai/seat-state.ts';
import { catalogFor } from '../../src/data/catalog.ts';
import { mockDecisionRequest, player } from './fixtures.mjs';

const speak={action:'game_chat',channel:'game'}, end={action:'end_speech'}, recall={action:'recall'};
const explosion={action:'use_skill',skill:'self_destruct',skill_instance_id:'3'};
function speaker(phase='day_speech',kind) {
    const pair=player([speak,end]);
    pair.self.chat.game='write';
    Object.assign(pair.room.current_game,{day:2,night:2,phase,speaker:2,sheriff:2,
        speech:{current:2,order:[3,2],index:1,next:null},
        vote:kind ? {kind,round:1,candidates:[3,2]} : null});
    return pair;
}
function project(pair,extra={}) {
    const record=observation({pair,actions:[...pair.self.actions,recall],rows:[],gap:false,feedback:null,recall:'',
        remaining:199998,windowRemainingMs:209998,requestsRemaining:9,...extra});
    const {prompt,definitions}=decisionPrompt(record,extra.language);
    return {...JSON.parse(prompt),definitions};
}

test('all seat languages carry the public duty in both the actual model request and its speech tool',async t=>{
    let body;
    const send=mockDecisionRequest(t,b=>body=b);
    const description=()=>body.tools.find(t=>t.function.name==='speak').function.description;
    for(const language of languages){
        const tr=translator(language);
        const day=speaker();
        for(const [pair,goal] of [[day,tr('asSheriffSpeakingLastRecommend')],[speaker('sheriff_speech'),tr('speechCampaign')],
            [speaker('tie_speech','sheriff'),tr('speechCampaign')],[speaker('tie_speech','exile'),tr('speechDefense')],
            [speaker('last_words'),tr('speechLastWords')]]){
            const view=await send(pair,[],false,'',{language});
            assert.ok(view.task.includes(tr('actNow'))); // The mock request allows only 20 seconds.
            assert.ok(project(pair,{language}).task.includes(tr('decisionTarget',{seconds:pair===day?40:30})));
            assert.ok(view.task.includes(goal.trim()));
            assert.ok(view.task.includes(tr('speechQuick')));
            assert.ok(description().includes(goal.trim()));
            assert.equal(view.task.includes(tr('speechPlans').trim()),pair===day);
            assert.equal(description().includes(tr('speechPlans').trim()),pair===day);
            if(pair!==day)assert.ok(!(description()+view.task).includes(tr('asSheriffSpeakingLastRecommend')));
        }
        const board=day.room.current_game;
        board.speech={current:2,order:[2,3],next:3,index:0};
        assert.ok(project(day,{language}).task.includes(tr('speechDay').trim()));
        board.speech={current:2,order:[2],next:null,index:0};
        const restart=[{stream:'public',event:{seq:'1',event:'public_skill_used',skill:'restart_vote',actor:2,window_id:'7'}}];
        assert.ok(project(day,{language,rows:restart}).task.includes(tr('asSheriffSpeakingLastRecommend')));
        const unknown=project(speaker('tie_speech'),{language});
        for(const s of [tr('speechCampaign'),tr('speechDefense'),tr('asSheriffSpeakingLastRecommend')])
            assert.ok(!unknown.task.includes(s.trim()));
    }
});

test('ordinary daytime advice makes disclosure optional without altering the role rules or other decisions',()=>{
    for(const language of languages){
        const tr=translator(language), {roles}=catalogFor(language);
        for(const role of ['seer','mirror_maiden']){
            const pair=speaker();
            pair.self.current_game.role=role;
            const view=project(pair,{language});
            assert.equal(view.roleRule,roles[role].summary);
            assert.equal(view.referencePlay,tr(role==='seer'?'speechSeer':'speechMirrorMaiden'));
            assert.notEqual(view.referencePlay,roles[role].play);
            pair.room.current_game.sheriff=3;
            assert.ok(project(pair,{language}).task.includes(tr('speechPlans').trim()));
            pair.room.current_game.speaker=3;
            assert.equal(project(pair,{language,actions:[{action:'wait'}]}).referencePlay,roles[role].play);
        }
    }
});

test('an exile runoff asks even a wolf sheriff to defend themselves without obscuring rules or public history',()=>{
    const pair=speaker('tie_speech','exile');
    pair.self.actions.push(explosion);
    Object.assign(pair.self.current_game,{role:'werewolf',dealt_role:'werewolf',faction:2});
    pair.room.current_game.configuration.deck={werewolf:2,seer:1,villager:3};
    const quote='3 号刚说过归票', rows=[{stream:'public',event:{event:'chat',seq:'1',seat:3,channel:'game',window_id:'7',text:quote}}];
    for(const language of languages){
        const tr=translator(language);
        const view=project(pair,{language,rows,notes:[{id:1,text:quote}]});
        const tools=[...view.definitions.values()].map(d=>d.description).join(' ');
        assert.ok(view.task.includes(tr('speechDefense').trim()));
        assert.ok(view.definitions.get('use_skill_3').description.includes(tr('speechSaveExplosion')));
        const description=view.definitions.get('speak').description;
        assert.ok(description.includes(tr('speechPublicChat')) && description.includes(tr('speechPackPrivacy')));
        assert.ok(!description.includes(tr('chatTask')) && !description.includes(tr('publicAdvice')));
        assert.ok(!(view.task+tools).includes(tr('asSheriffSpeakingLastRecommend')));
        assert.ok(!tools.includes(tr('saveExplosion')));
        if(language==='zh-Hans')assert.doesNotMatch(view.task+tools,/归票|投票倾向|警徽流/);
        assert.equal(view.wolfTactics,undefined);
        assert.equal(view.referencePlay,undefined);
        assert.ok(view.roleRule && view.deckGuide.skills.self_destruct);
        assert.equal(view.history[0].recent[0].text,quote);
        assert.equal(view.notes[0].text,quote);
        const first=speaker('tie_speech','exile');
        Object.assign(first.room.current_game,{sheriff:3,speech:{current:2,order:[2,3],index:0,next:3}});
        const other=project(first,{language});
        assert.ok(other.task.includes(tr('speechDefense').trim()));
        assert.ok(other.definitions.get('speak').description.includes(tr('speechDefense').trim()));
        assert.ok(!other.definitions.get('speak').description.includes(tr('speechPackPrivacy')));
        assert.equal(other.referencePlay,undefined);
    }
    pair.room.current_game.speaker=3;
    const listener=project(pair,{actions:[explosion,{action:'wait'},recall]});
    assert.match(listener.task,/旁听/);
    assert.doesNotMatch(listener.task+listener.definitions.get('use_skill_3').description,/归票|直接自辩|反复推演/);
});

test('two lookup batches and a note do not finish a public task or exhaust the lookup tool',()=>{
    const pair=speaker(), state=new WindowState('8');
    for(const [index,batchId] of ['A','B'].entries()){
        recordRecalls(state.recallLog,Array.from({length:4},(_,i)=>({
            batchId,index:i,tool:'recall',state:'success',args:{speaker:i+index*4},
            value:{query:'',speaker:i+index*4,gap:false,entries:[{source:'public',event:{seq:String(index*4+i+1),event:'chat',text:batchId+i}}]},
        })));
    }
    state.attempts=3;
    state.timing={count:3,totalMs:72000,lastMs:1500};
    const saved=JSON.parse(JSON.stringify(checkpoint(new GameMemory('seat'),state)));
    const restored=restoreWindow('8',saved,[]);
    const notes=[{id:1,text:'建议出 3，今晚验 2'}];
    const feedback={window:'8',steps:[{tool:'update_note',state:'success',args:notes[0]}]};
    for(const language of languages){
        const tr=translator(language);
        const props={language,notes,feedback,recallLog:restored.recallLog,timing:restored.timing};
        const view=project(pair,props);
        assert.equal(view.clock.recallRounds,2);
        assert.equal(view.clock.recallCalls,8);
        assert.equal(view.recallEvidence.entries.length,8);
        assert.ok(view.task.includes(tr('asSheriffSpeakingLastRecommend')) && view.task.includes(tr('speechFollowUp')));
        assert.ok(view.task.includes(tr('speechQuick')) && !view.task.includes(tr('speechSupplement')));
        assert.ok(view.definitions.has('recall'));
        assert.ok(!(view.task+view.definitions.get('speak').description).includes(notes[0].text));
        for(const extra of [{remaining:45000,windowRemainingMs:55000},{requestsRemaining:0}]){
            const urgent=project(pair,{...props,...extra});
            assert.ok(urgent.task.includes(tr('actNow')) && !urgent.task.includes(tr('speechFollowUp')));
            assert.ok(urgent.task.includes(tr('asSheriffSpeakingLastRecommend')));
        }
        const next=project(pair,{language,recallLog:restoreWindow('9',saved,[]).recallLog});
        assert.equal(next.clock.recallCalls,0);
        assert.ok(!next.task.includes(tr('speechFollowUp')));
    }
});

test('only a confirmed same-window public speech warrants a supplement, even before the echo arrives',()=>{
    const pair=speaker();
    const step={tool:'speak',state:'success',args:{text:'我已说明'}};
    const receipt={window:'8',steps:[step]};
    const chat={event:'chat',channel:'game',seq:'1',window_id:'8',seat:2,text:step.args.text};
    const row=(delta={},stream='public')=>({stream,event:{...chat,...delta}});
    for(const feedback of [receipt,{window:'8',modelBeforeAutomatic:receipt},{window:'8',previousBatch:receipt},
        {window:'8',corrections:[{...step,window:'8'}]},{window:'8',transportIssues:[{...step,window:'8'}]}]){
        const v=project(pair,{feedback});
        assert.match(v.task,/只补遗漏.*已说完.*end_speak/);
        assert.match(v.definitions.get('speak').description,/只补遗漏/);
    }
    assert.match(project(pair,{rows:[row()]}).task,/只补遗漏/);
    for(const extra of [{feedback:{...receipt,window:'7'}},{feedback:{window:'8',corrections:[{...step,window:'7'}]}},
        {feedback:{window:'8',steps:[{...step,state:'failed'}]}},{rows:[row({window_id:'7'})]},
        {rows:[row({seat:3})]},{rows:[row({channel:'faction'},'private')]},{rows:[row({event:'window_opened'})]}])
        assert.doesNotMatch(project(pair,extra).task,/只补遗漏/);
    for(const state of ['unconfirmed','speech_ended']){
        const pending=project(pair,{feedback:{window:'8',steps:[{...step,state}]}});
        assert.match(pending.task,/先核对/);
        assert.doesNotMatch(pending.task+pending.definitions.get('speak').description,/归票|反复推演|只补遗漏/);
        const prior={window:'7',steps:[{...step,state}]};
        for(const feedback of [prior,{window:'8',previousBatch:prior},{window:'8',transportIssues:[{...step,state,window:'7'}]}]){
            const next=project(pair,{feedback,remaining:2000});
            assert.match(next.task,/归票/);
            assert.doesNotMatch(next.task,/先核对|只补遗漏|本次请直接完成行动/);
        }
    }
    assert.doesNotMatch(project(pair,{actions:[end,recall]}).task,/归票|反复推演/);
    assert.doesNotMatch(project(pair,{actions:[speak]}).task,/end_speak/);
});

test('the seat queue remembers public speech after a note replaces its receipt and before its echo',async t=>{
    const original=Object.getOwnPropertyDescriptor(globalThis,'Worker');
    Object.defineProperty(globalThis,'Worker',{configurable:true,value:class {
        postMessage(data){
            if (!data.observation) return;
            this.onmessage({data:{ready:true}});
            this.onmessage({data:{dispatched:true,sentAt:performance.timeOrigin+performance.now()}});
            this.onmessage({data:{ok:true,calls:[{id:'end',index:0,tool:'end_speak',args:{}}]}});
        }
        terminate(){}
    }});
    t.after(()=>original?Object.defineProperty(globalThis,'Worker',original):delete globalThis.Worker);
    const pair=speaker(),memory=new GameMemory('');
    memory.feedback={window:'8',steps:[{tool:'append_note',state:'success'}]};
    const history=[{stream:'public',event:{seq:'1',window_id:'8',event:'window_opened',speaker:2}}];
    const queue={acceptedInWindow:(p,key)=>p===pair && p.room.window_id==='8' && key==='game_chat/game'};
    const session={history,pair,online:true,deadline:performance.now()+90000,client:{},queue};
    for(const window of ['8','9']){
        pair.room.window_id=pair.room.current_game.window_id=window;
        const state=new WindowState(window);
        const runner=new DecisionRunner(session,memory,state,pair,[],()=>true,()=>{});
        const reply=await requestDecision(runner,{config:{provider:'deepseek',model:'mock',language:'zh-Hans',reasoningEffort:'low',apiKey:'fake'},
            menu:[speak,end],permit:state.budget(),passive:false,count:()=>{}});
        assert.equal(JSON.parse(reply.entry.input).task.includes('只补遗漏'),window==='8');
    }
});

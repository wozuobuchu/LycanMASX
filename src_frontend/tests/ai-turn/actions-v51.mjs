import assert from 'node:assert/strict';
import test from 'node:test';
import { languages } from '../../src/i18n/index.ts';
import { promptTranslator as translator } from '../../src/i18n/prompts.ts';
import { recordRecalls } from '../../src/ai/context/recall-log.ts';
import { acknowledgeFeedback,correctDecision,mergeFeedback } from '../../src/ai/decision-feedback.ts';
import { decisionPrompt } from '../../src/ai/tool-input.ts';
import { actionMenu } from '../../src/ai/action-menu.ts';
import { actionResult } from '../../src/ai/action-result.ts';
import { checkpoint,restoreMemory,restoreWindow } from '../../src/ai/decision-recovery.ts';
import { GameMemory } from '../../src/ai/game-memory.ts';
import { WindowState } from '../../src/ai/seat-state.ts';
import { observation } from '../../src/ai/turn.ts';
import { player,mockDecisionRequest,decision } from './fixtures.mjs';

const recall={action:'recall'}, pass={action:'pass'}, chat={action:'game_chat',channel:'faction'};
const speak={action:'game_chat',channel:'game'}, end={action:'end_speech'};
const explode={action:'use_skill',skill:'self_destruct',skill_instance_id:'18',min_targets:0,max_targets:0};
const receipt={window:'8',steps:[{tool:'speak',state:'success',args:{text:'现在自爆'}}]};
const timing=lastMs=>({lastMs,totalMs:lastMs,count:1});
function night(skill='inspect_role'){
    const pair=player([{action:'use_skill',skill,skill_instance_id:'4',min_targets:1,max_targets:1,candidates:[3]},pass]);
    const wolf=skill==='wolf_attack';
    Object.assign(pair.room.current_game,{phase:'night_actions',night_step:wolf?'wolves':'seer'});
    if(wolf) Object.assign(pair.self.current_game,{role:'werewolf',dealt_role:'werewolf',faction:2});
    return pair;
}
function speaker(){
    const pair=player([speak,explode,end]);
    Object.assign(pair.room.current_game,{phase:'day_speech',speaker:2,speech:{current:2,order:[2],index:0,next:null}});
    Object.assign(pair.self.current_game,{role:'werewolf',dealt_role:'werewolf',faction:2});
    pair.self.chat.game='write';
    return pair;
}
function view(pair,{remaining=64998,language='zh-Hans',...extra}={}){
    const raw=observation({pair,language,actions:[...pair.self.actions,recall],rows:[],gap:false,recall:'',feedback:null,
        remaining,windowRemainingMs:remaining+10000,requestsRemaining:9,...extra});
    const {prompt,definitions}=decisionPrompt(raw,language);
    return {...JSON.parse(prompt),definitions};
}

test('only the primary task gets one fixed target, never a fresh allowance on a continuation',()=>{
    const candidacy={action:'sheriff_candidacy',standing:[false]};
    const solo=player([candidacy]), campaign=speaker(), sheriff=speaker();
    campaign.room.current_game.phase='sheriff_speech';
    campaign.self.actions=[speak,candidacy,end];
    sheriff.room.current_game.sheriff=2;
    const targets=[5,10,15,30,40];
    for(const language of languages){
        const tr=translator(language);
        const check=(pair,expected,extra={})=>{
            const {task}=view(pair,{language,...extra});
            // Japanese advice starts with the number, so match from the start of the hint.
            assert.deepEqual(targets.filter(n=>task.includes(' '+tr('decisionTarget',{seconds:n}))),expected);
            return task;
        };
        for(const standing of [[true,false],[false]]){
            solo.room.current_game.phase=standing.length===2?'sheriff_signup':'sheriff_speech';
            check(solo,[5],{actions:[{...candidacy,standing},recall]});
        }
        for(const phase of ['collaboration','badge_transfer','death_skill']){
            const pair=player([decision('4')]);
            pair.room.current_game.phase=phase;
            assert.ok(check(pair,[15]).includes(tr('submitSkill')));
        }
        check(speaker(),[30]);
        check(campaign,[30]);
        check(sheriff,[40],{remaining:40000});
        for(const extra of [{requestsRemaining:8},{firstRequest:false},{timing:timing(1000)},
            {feedback:{window:'8',requestFailed:true}},{recallLog:{calls:[],incomplete:true}},
            {passive:true},{actions:[end,recall]},{actions:[chat,recall,{action:'wait'}]},
            {feedback:{window:'7',steps:[{tool:'vote',state:'unconfirmed'}]}}])
            check(sheriff,[],extra);
        for(const [pair,remaining] of [[sheriff,39999],[campaign,29999],[night(),14999],[solo,10000]]){
            const task=check(pair,[],{remaining});
            assert.ok(task.includes(tr('actNow')) && !task.includes(tr('recallEarly')) && !task.includes(tr('recallIfNeeded')));
        }
    }
});

test('a guard with an outstanding move gets the actual note status without inferring a target',()=>{
    const pair=night('protect'), saved={tool:'append_note',state:'success',args:{text:'决定守 6 号'}};
    const pending={...saved,state:'note_pending'}, failed={tool:'delete_note',state:'failed'};
    for(const language of languages){
        const tr=translator(language);
        for(const [steps,status] of [[[saved],'noteEditsDone'],[[pending],'noteEditsPending'],[[saved,pending],'noteEditsPending'],
            [[failed,pending],'noteEditsFailed'],[[{tool:'update_note',state:'expired'}],'noteEditsFailed'],
            [[saved,{tool:'set_speech_direction',state:'success'}],'noteEditsDone']]){
            const v=view(pair,{language,remaining:7200,requestsRemaining:8,timing:timing(57800),feedback:{window:'8',steps}});
            assert.ok(v.task.includes(tr(status)) && v.task.includes(tr('actAfterNotes')));
            assert.ok(v.task.includes(tr('submitSkill')) && v.task.includes(tr('actNow')));
            assert.ok(v.task.includes(tr('decisionCost',{previous:57.8,remaining:7.2})) && !v.task.includes(tr('decisionTarget',{seconds:15})));
            assert.ok(!v.task.includes(saved.args.text) && !v.task.includes(tr('recallEarly')));
            assert.deepEqual([...v.definitions.keys()],['use_skill_4','pass','recall']);
        }
    }
});

test('mixed batches, inherited receipts and seats without an active task get no note-only reminder',()=>{
    const pair=night(), note={tool:'append_note',state:'success'}, batch={window:'8',steps:[note]};
    const tr=translator('zh-Hans');
    for(const feedback of [{...batch,window:'7'},{...batch,automatic:true},
        mergeFeedback(batch,{window:'8',requestFailed:true}),{window:'8',previousBatch:batch},
        {window:'8',modelBeforeAutomatic:batch},{window:'8',corrections:[{...note,window:'8'}]},
        {window:'8',transportIssues:[{...note,window:'8'}]},{...batch,steps:[{...note,lateReceipt:{}}]},
        ...['recall','speak','use_skill_4','vote','wait','faction_chat'].map(tool=>({...batch,steps:[note,{tool,state:'success'}]}))])
        assert.ok(!view(pair,{feedback}).task.includes(tr('actAfterNotes')));
    for(const extra of [{passive:true},{actions:[chat,recall]},{actions:[recall,{action:'wait'}]},
        {feedback:{...batch,previousBatch:{window:'8',steps:[{tool:'use_skill_4',state:'unconfirmed'}]}}}])
        assert.ok(!view(pair,{feedback:batch,...extra}).task.includes(tr('actAfterNotes')));
    const previousBatch={...batch,window:'7'};
    for(const feedback of [previousBatch,{window:'8',previousBatch}]){
        const v=view(pair,{feedback,firstRequest:true});
        assert.ok(v.task.includes(tr('decisionTarget',{seconds:15})) && !v.task.includes(tr('actAfterNotes')));
    }
});

test('night decisions use fixed advice and batch necessary lookups early without allocating a lookup budget',()=>{
    const pair=night();
    for(const language of languages){
        const tr=translator(language);
        for(const remaining of [64998,40000,90000,15000]){
            const v=view(pair,{language,remaining});
            assert.ok(v.task.includes(tr('decisionTarget',{seconds:15})) && v.task.includes(tr('submitSkill')));
            assert.ok(v.task.includes(tr('recallEarly')) && v.task.includes(tr('chooseNightSkills')) && v.task.includes(tr('passNightSkills')));
            assert.equal(v.clock.remainingMs,remaining);
            assert.equal(v.clock.windowRemainingMs,remaining+10000);
            assert.equal(v.clock.previousRequestMs,undefined);
            assert.deepEqual([...v.definitions.keys()],['use_skill_4','pass','recall']);
        }
        for(const extra of [{actions:pair.self.actions},{requestsRemaining:8},{timing:timing(9000)},
            {requestsRemaining:0},{recallLog:{calls:[],incomplete:true}},{passive:true},
            {feedback:{window:'8',steps:[{tool:'use_skill_4',state:'unconfirmed'}]}}])
            assert.ok(!view(pair,{language,...extra}).task.includes(tr('recallEarly')));
        const urgent=view(pair,{language,remaining:10000});
        assert.ok(urgent.task.includes(tr('actNow')) && !urgent.task.includes(tr('recallEarly')));
        assert.ok(urgent.definitions.has('recall'));
        const mandatory=night('dream');
        mandatory.self.actions.pop();
        assert.ok(!view(mandatory,{language}).task.includes(tr('passNightSkills')));
        assert.ok(!view(speaker(),{language}).task.includes(tr('recallEarly')));
    }
});

test('night follow-ups compare elapsed time and remaining time without restarting the lookup allowance',()=>{
    for(const [skill,count,lastMs,remaining,gap] of [
        ['wolf_attack',5,18089,46777,false],['inspect_role',5,18089,46777,false],['inspect_role',2,58827,6078,true],
    ]){
        const pair=night(skill),recallLog={calls:[]};
        const steps=Array.from({length:count},(_,index)=>({state:'success',tool:'recall',batchId:'a',index,args:{speaker:index},
            value:{query:'',speaker:index,gap,entries:[{source:'public',event:{event:'chat',seq:String(index+1),text:'原文'+index}}]}}));
        recordRecalls(recallLog,steps);
        for(const language of languages){
            const tr=translator(language);
            const v=view(pair,{language,remaining,requestsRemaining:8,timing:timing(lastMs),recallLog,gap});
            assert.ok(v.task.includes(gap?tr('decisionCost',{previous:58.8,remaining:6.1}):tr('decisionCost',{previous:18.1,remaining:46.8})));
            assert.equal(v.task.includes(tr('recallUncertain')),gap);
            const attack=skill==='wolf_attack';
            assert.equal(v.task.includes(tr('finishNightAction')),!attack);
            assert.equal(v.task.includes(tr('packAttack',{tool:'use_skill_4'})),attack);
            assert.ok(!v.task.includes(tr('recallIfNeeded')));
            assert.equal(v.task.includes(tr('decisionHurry')),gap);
            assert.equal(v.task.includes(tr('actNow')),gap);
            assert.equal(v.task.includes(tr('recallMissingFact')),!gap && !attack);
            assert.equal(v.clock.recallCalls,count);
            assert.equal(v.recallEvidence.entries.length,count);
            assert.ok(v.definitions.has('recall') && v.definitions.has('use_skill_4'));
        }
    }
});

test('active decisions can compare request costs while passive seats and outstanding commands remain quiet',()=>{
    const pair=night('wolf_attack');
    const props={timing:timing(10000),remaining:40000};
    for(const language of languages){
        const tr=translator(language), io={language,...props};
        const cost=tr('decisionCost',{previous:10,remaining:40});
        assert.ok(view(speaker(),io).task.includes(cost));
        for(const extra of [{passive:true},{actions:[chat,recall,{action:'wait'}]},
            {feedback:{window:'8',steps:[{tool:'use_skill_4',state:'unconfirmed'}]}}]){
            const {task,definitions}=view(pair,{...io,...extra});
            assert.ok(!task.includes(cost) && !task.includes(tr('chooseNightSkills')) && !task.includes(tr('passNightSkills')));
            assert.ok(!task.includes('use_skill_4') && !task.includes(tr('tacticalPass')));
            assert.ok(!definitions.get('use_skill_4')?.description.includes(translator(language)('packVote')));
        }
    }
});

test('a lone wolf receives the direct attack task on the first request, with or without a tactical pass',()=>{
    const pair=night('wolf_attack');
    const attack={...pair.self.actions[0],skill_instance_id:'52',candidates:[0]};
    for(const language of languages){
        const tr=translator(language);
        for(const [remaining,actions] of [[64998,[attack,pass,recall]],[10000,[attack]]]){
            const v=view(pair,{language,remaining,actions});
            assert.ok(v.task.startsWith(tr('packAttack',{tool:'use_skill_52'})));
            assert.equal(v.task.includes(tr('tacticalPass')),actions.includes(pass));
            assert.equal(v.task.includes(tr('actNow')),remaining===10000);
            assert.equal(v.task.includes(tr('decisionTarget',{seconds:15})),remaining>10000);
            for(const hint of [tr('chooseNightSkills'),tr('passNightSkills'),tr('recallEarly'),tr('recallIfNeeded'),tr('chooseSkills')])
                assert.ok(!v.task.includes(hint));
            assert.equal(v.referencePlay,undefined);
            assert.ok(v.roleRule);
            assert.deepEqual([...v.definitions.keys()],actions.includes(pass)?['use_skill_52','pass','recall']:['use_skill_52']);
            const tool=v.definitions.get('use_skill_52');
            assert.ok(tool.description.includes(tr('packVote')));
            assert.deepEqual(tool.schema.parse({targets:[0]}),{targets:[0]});
            assert.ok(!tool.schema.safeParse({targets:[3]}).success);
        }
    }
});

test('the pack task follows current faction, phase and playable offer, including a reopened target',()=>{
    const pair=night('wolf_attack'), hand=pair.self.current_game, board=pair.room.current_game;
    const [attack]=pair.self.actions;
    pair.self.actions.push(chat);
    pair.self.chat.faction='write';
    const state=new WindowState('8'), memory=new GameMemory('wolf');
    const check=expected=>{
        const actions=actionMenu(pair,{history:[]},memory,state);
        const v=view(pair,{actions});
        assert.equal(v.task.includes('use_skill_4'),expected);
        assert.equal(!!v.definitions.get('use_skill_4')?.description.includes('本次回复中投刀'),expected);
        const wolfChat=v.definitions.get('faction_chat');
        assert.equal(!!wolfChat?.description.includes('同一回复'),expected);
        assert.equal(!!v.wolfTactics,!expected && hand.faction===2 && !!wolfChat);
    };
    hand.role=hand.dealt_role='awakened_lonely_maiden';
    check(true);
    hand.faction=1;
    check(false);
    hand.faction=2;
    board.night_step='seer';
    check(false);
    board.night_step='wolves';
    attack.skill='awakened_attack';
    check(false);
    attack.skill='wolf_attack';
    attack.candidates=[];
    check(false);
    attack.candidates=[0,3];
    hand.submitted=[{action:'use_skill',skill_instance_id:'4',targets:[3]}];
    check(false);
    attack.candidates=[0];
    check(true);
    state.passSequence='5';
    hand.last_sequence='4';
    check(false);
});

test('old receipts suppress urgency but only unresolved current commands hold the pack task',()=>{
    const pair=night('wolf_attack');
    for(const state of ['unconfirmed','speech_ended']){
        const step={tool:'end_speak',state};
        for(const window of ['7','8']){
            const prior={window,steps:[step]};
            for(const feedback of [prior,{window:'8',previousBatch:prior},{window:'8',modelBeforeAutomatic:prior},
                {window:'8',transportIssues:[{...step,window}]}]){
                const v=view(pair,{feedback,remaining:2000,requestsRemaining:0});
                assert.equal(v.task.includes('use_skill_4'),window==='7');
                assert.equal(v.task.includes('明确战术收益'),window==='7');
                assert.equal(v.definitions.get('use_skill_4').description.includes('本次回复中投刀'),window==='7');
                assert.doesNotMatch(v.task,/本次请直接完成行动|推理只剩/);
            }
        }
    }
});

test('a rehost distinguishes a reopened attack and its transport summary from another pending command',()=>{
    const pair=night('wolf_attack'),hand=pair.self.current_game;
    const args={targets:[3]},step={batchId:'cast',index:0,tool:'use_skill_4',args,
        ...actionResult({state:'skill_reopened',transportIssue:'timeout'},args)};
    const prior=mergeFeedback(undefined,{window:'8',steps:[step]});
    assert.equal(prior.transportIssues.length,1);
    const saved=checkpoint(new GameMemory('wolf'),new WindowState('8'));
    const rehost=feedback=>{
        const memory=restoreMemory('wolf',saved,JSON.parse(JSON.stringify(feedback)),{window:'8'});
        const state=restoreWindow('8',saved,memory.notebook.pending);
        const actions=actionMenu(pair,{history:[]},memory,state);
        return view(pair,{actions,feedback:memory.feedback});
    };
    hand.submitted=[{action:'use_skill',skill_instance_id:'4',...args}];
    assert.doesNotMatch(rehost(prior).task,/投刀/);
    hand.submitted=[];
    pair.self.actions[0].candidates=[0];
    const live=rehost(prior);
    assert.match(live.task,/use_skill_4 投刀.*明确战术收益/);
    assert.equal(live.feedback.steps[0].invalidated,undefined);
    assert.deepEqual(live.definitions.get('use_skill_4').schema.parse({targets:[0]}),{targets:[0]});
    assert.ok(!live.definitions.get('use_skill_4').schema.safeParse(args).success);
    for(const extra of [{batchId:'other'},{index:1}]){
        const issue={...prior.transportIssues[0],...extra};
        const v=rehost({...prior,transportIssues:[...prior.transportIssues,issue]});
        assert.doesNotMatch(v.task,/投刀|明确战术收益/);
    }
});

test('a delivered late correction cannot turn into a fresh speech receipt on recovery',()=>{
    const pair=speaker(),ref={batchId:'talk',index:0};
    const pending={window:'8',steps:[{...receipt.steps[0],...ref,state:'unconfirmed'}]};
    const {feedback}=correctDecision({...pending,outcome:''},pending,ref,{state:'accepted'});
    const delivered=acknowledgeFeedback(feedback,feedback.corrections,feedback.transportIssues);
    assert.ok(delivered.steps[0].lateReceipt);
    for(const language of languages){
        const tr=translator(language);
        const v=view(pair,{language,feedback:delivered});
        assert.ok(v.task.includes(tr('speechSupplement')));
        assert.ok(!(v.task+v.definitions.get('speak').description).includes(tr('speechReceipt')));
    }
});

test('the model sees only confirmed speech, the still available tools and permission to bluff in all languages',async t=>{
    let wire;
    const send=mockDecisionRequest(t,body=>wire=body);
    const pair=speaker();
    for(const language of languages){
        const tr=translator(language),action=tr('speechExecute',{tools:'use_skill_18'});
        const v=await send(pair,[],false,'',{language,feedback:receipt});
        const description=wire.tools.find(a=>a.function.name==='speak').function.description;
        for(const task of [v.task,description]){
            assert.ok(task.includes(tr('speechReceipt')) && task.includes(action));
            assert.ok(!task.includes('现在自爆'));
        }
        assert.ok(v.task.includes(tr('speechHandoff')));
        assert.ok(wire.tools.some(a=>a.function.name==='use_skill_18'));
        const first=view(pair,{language});
        assert.ok(first.task.includes(action) && !first.task.includes(tr('speechReceipt')));
        const notes={window:'8',steps:[{state:'success',tool:'append_note'},...receipt.steps]};
        assert.ok(view(pair,{language,feedback:notes}).task.includes(tr('speechReceipt')));
    }
    pair.room.current_game.phase='sheriff_speech';
    pair.self.actions=[speak,{action:'sheriff_candidacy',standing:[false]},end];
    const withdrawal=view(pair,{feedback:receipt});
    assert.match(withdrawal.task,/只确认了发言.*sheriff_candidacy/);
    assert.doesNotMatch(withdrawal.task,/use_skill_18/);
    assert.match(withdrawal.definitions.get('end_speak').description,/保留候选资格/);
});

test('the latest speech alone cannot disprove a submitted skill or override a retry, correction or stale receipt',()=>{
    const pair=speaker(),skill={tool:'use_skill_18',state:'success'};
    const withSkill=state=>({...receipt,steps:[...receipt.steps,{...skill,state}]});
    for(const feedback of [withSkill('success'),withSkill('failed'),withSkill('skipped'),
        {window:'9',steps:receipt.steps},{window:'8',previousBatch:receipt},{...receipt,automatic:true},
        mergeFeedback(receipt,{window:'8',requestFailed:true}),{...receipt,superseded:true},
        {...receipt,corrections:[{...skill,window:'8'}]}, {...receipt,transportIssues:[{...skill,window:'8'}]}]){
        const v=view(pair,{feedback});
        assert.doesNotMatch(v.task+v.definitions.get('speak').description,/只确认了发言/);
    }
    for(const state of ['unconfirmed','speech_ended']){
        const v=view(pair,{feedback:withSkill(state)});
        assert.match(v.task,/先核对/);
        assert.doesNotMatch(v.task+v.definitions.get('speak').description,/只确认了发言|交棒前调用|直接调用 end_speak/);
    }
    const echo={stream:'public',event:{event:'chat',seq:'1',channel:'game',seat:2,window_id:'8',text:'我已自爆'}};
    for(const extra of [{rows:[echo]},{publicSpeechAccepted:true},{feedback:{window:'8',corrections:[{...receipt.steps[0],window:'8'}]}}]){
        const {task}=view(pair,extra);
        assert.match(task,/只补遗漏.*发言本身不会执行其他操作/);
        assert.doesNotMatch(task,/只确认了发言/);
    }
    assert.doesNotMatch(view(pair,{actions:[speak,end],feedback:receipt}).task,/只确认了发言|交棒前调用/);
    const after=view(pair,{actions:[explode,end],feedback:receipt});
    assert.match(after.task,/只确认了发言.*use_skill_18/);
    assert.doesNotMatch(after.task,/调用 speak/);
    pair.room.current_game.speaker=3;
    assert.doesNotMatch(view(pair,{feedback:receipt,actions:[explode,{action:'wait'}]}).task,/只确认了发言|交棒前调用/);
});

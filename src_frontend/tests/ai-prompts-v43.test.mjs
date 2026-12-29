import assert from 'node:assert/strict';
import test from 'node:test';
import { languages } from '../src/i18n/index.ts';
import { promptTranslator as translator } from '../src/i18n/prompts.ts';
import { catalogFor } from '../src/data/catalog.ts';
import { observation } from '../src/ai/turn.ts';
import { decisionPrompt, parseToolInput } from '../src/ai/tool-input.ts';
import { decision, mockDecisionRequest, player } from './ai-turn/fixtures.mjs';

test('each active skill has one localized rule on the wire and independent instance constraints',async t=>{
    let body;
    const request=mockDecisionRequest(t,value=>body=value);
    const inspect={action:'use_skill',skill:'inspect_alignment',min_targets:1,max_targets:1};
    const pair=player([
        {...inspect,skill_instance_id:'11',candidates:[0,4]},
        {...inspect,skill_instance_id:'98',source:{origin:'granted',seat:6},candidates:[3,5]},
    ]);
    pair.room.current_game.phase='night_actions';
    pair.room.current_game.configuration.deck={seer:1,werewolf:2,villager:2};
    pair.self.current_game.skills=[
        {skill:'inspect_alignment',skill_instance_id:'11',previous_targets:[3]},
        {skill:'inspect_alignment',skill_instance_id:'98',source:{origin:'granted',seat:6},remaining:1},
        {skill:'protect',skill_instance_id:'99',source:{origin:'granted',seat:6},remaining:0},
    ];
    for (const language of languages) {
        const view=await request(pair,[],false,'',{language});
        const {skills}=catalogFor(language);
        const {name,effect}=skills.inspect_alignment;
        const [native,gift]=body.tools.map(tool=>tool.function);
        assert.deepEqual([native.name,gift.name],['use_skill_11','use_skill_98']);
        assert.ok(native.description.includes(name) && native.description.includes(effect));
        assert.ok(gift.description.includes(native.name));
        assert.equal([JSON.stringify(view),native.description,gift.description].join('\n').split(effect).length-1,1);
        assert.deepEqual(native.parameters.properties.targets.items.enum,[0,4]);
        assert.deepEqual(gift.parameters.properties.targets.items.enum,[3,5]);
        assert.ok(view.options.every(a=>!('task' in a) && !('key' in a)));
        assert.deepEqual(view.options[1].source,{origin:'granted'});
        const skill=id=>view.private.skills.find(row=>row.skill_instance_id===id);
        assert.deepEqual(skill('11').previous_targets,[3]);
        assert.deepEqual(skill('98').source,{origin:'granted'});
        assert.equal(skill('98').remaining,1);
        assert.equal(skill('99').rule,skills.protect.effect);
    }
    assert.equal(pair.self.actions[1].source.seat,6);
});

test('copies share only base rules, even if an enhanced instance comes first',async t=>{
    let tools;
    const request=mockDecisionRequest(t,body=>tools=body.tools.map(entry=>entry.function));
    const instances=[
        {skill:'protect',skill_instance_id:'71',enhanced:true},
        {skill:'protect',skill_instance_id:'33',enhanced:false},
        {skill:'pure_white_inspection',skill_instance_id:'57',enhanced:true},
        {skill:'awakened_attack',skill_instance_id:'47',enhanced:true},
        {skill:'awakened_attack',skill_instance_id:'48',enhanced:false},
    ];
    const pair=player(instances.map(({skill,skill_instance_id})=>({action:'use_skill',skill,skill_instance_id})));
    pair.self.current_game.skills=instances.toReversed();
    for (const language of languages) {
        const tr=translator(language);
        await request(pair,[],false,'',{language});
        const description=id=>tools.find(tool=>tool.name==='use_skill_'+id).description;
        assert.ok(description(71).includes(tr('enhancedGuard')));
        assert.ok(!description(33).includes(tr('enhancedGuard')));
        assert.ok(description(33).includes('use_skill_71'));
        assert.ok(description(57).includes(tr('nonlethalInspection')));
        assert.ok(description(47).includes(tr('piercingAttack')));
        assert.ok(description(48).includes(tr('normalAttack')));
    }
});

test('current ballot and invitation instructions follow the offered action in each language',async t=>{
    let body;
    const request=mockDecisionRequest(t,value=>body=value);
    const description=()=>body.tools[0].function.description;
    for (const language of languages) {
        const tr=translator(language);
        const pair=player([{action:'vote',candidates:[0,3]}]);
        const board=pair.room.current_game;
        board.phase='sheriff_vote';
        const send=()=>request(pair,[],false,'',{language});
        const hint=' '+[tr('shortDecision',{seconds:20}),tr('decisionTarget',{seconds:10}),tr('votePromptly')].join(' ');
        assert.equal((await send()).task,tr('electSheriff')+hint);
        assert.equal(description(),tr('voteRequired')+tr('skipRecordsIncomplete'));
        if(language==='en')assert.match(description(),/target\. Skip records incomplete\./);
        board.phase='exile_vote';
        pair.self.actions[0].candidates.push(null);
        assert.equal((await send()).task,tr('exileBallot')+hint);
        assert.equal(description(),tr('voteTask')+tr('skipRecordsIncomplete'));
        board.phase='tie_vote';
        for(const kind of ['sheriff','exile']){
            board.vote={kind,round:1,candidates:[0,3]};
            const first=await request(pair,[],false,'',{language,localActions:[{action:'recall'}]});
            assert.equal(first.task,tr(kind==='sheriff'?'electSheriff':'exileBallot')+hint);
            assert.ok(body.tools.some(t=>t.function.name==='recall'));
            assert.deepEqual(first.options[0].candidates,[0,3,null]);
        }
        pair.self.actions=[decision('4')];
        board.phase='badge_transfer';
        await send();
        assert.ok(description().includes(tr('badgeDecision')));
        board.phase='collaboration';
        pair.self.actions=[{action:'decision',decision_id:'5',target:3,helpers:[0,2],choices:['accept','reject']}];
        await send();
        assert.ok(description().includes(tr('approvePoison')));
    }
});

test('the request budget and persistent direction are independent of the required move',()=>{
    const pair=player([{action:'vote',candidates:[0,1]}]);
    pair.room.current_game.phase='exile_vote';
    pair.room.current_game.configuration.rules.sheriff=true;
    const direction='counterclockwise';
    const actions=[...pair.self.actions,{action:'set_speech_direction',direction}];
    const record=observation({pair,actions,rows:[],gap:false,remaining:5000,windowRemainingMs:73000,
        requestsRemaining:0,recall:'',feedback:null});
    const {definitions,prompt}=decisionPrompt(record);
    const view=JSON.parse(prompt);
    assert.equal(view.clock.remainingMs,5000);
    assert.equal(view.clock.windowRemainingMs,73000);
    assert.equal(view.clock.requestsRemaining,0);
    assert.ok(!prompt.includes('batchesRemaining'));
    const tr=translator('zh-Hans');
    assert.equal(view.task,[tr('exileBallot'),tr('shortDecision',{seconds:5}),tr('votePromptly'),tr('actNow')].join(' '));
    assert.ok(!prompt.includes(direction));
    assert.deepEqual(view.options.map(a=>a.tool),['vote']);
    const setting=definitions.get('set_speech_direction');
    assert.ok(setting.description.includes(direction));
    assert.equal(parseToolInput(setting,{direction}).invalid,undefined);
    assert.equal(parseToolInput(setting,{direction:'other'}).invalid,true);
    assert.equal(parseToolInput(definitions.get('vote'),{target:0}).invalid,undefined);
    assert.equal(parseToolInput(definitions.get('vote'),{target:null}).invalid,true);
});

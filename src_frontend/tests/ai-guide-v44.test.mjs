import assert from 'node:assert/strict';
import test from 'node:test';
import { languages, translator } from '../src/i18n/index.ts';
import { catalogFor, roleFaction, roleIndex, skillIndex } from '../src/data/catalog.ts';
import { decision, mockDecisionRequest, player } from './ai-turn/fixtures.mjs';

test('public guides use only localized briefs, initial factions and native skills in enum order',async t=>{
    const request=mockDecisionRequest(t);
    const pair=player([decision('1')]);
    pair.room.current_game.configuration.deck=Object.fromEntries(roleIndex.keys.toReversed().map(role=>[role,2]));
    for (const language of languages) {
        const {roles,skills}=catalogFor(language);
        const {deckGuide,roleRule,referencePlay}=await request(pair,[],false,'',{language});
        assert.equal(roleRule,roles.seer.summary);
        assert.equal(referencePlay,roles.seer.play);
        assert.deepEqual(Object.keys(deckGuide.roles),roleIndex.keys);
        const native=new Set();
        for (const [id,{name,brief,summary,nativeSkills}] of Object.entries(roles)) {
            assert.ok(brief.trim() && brief.length<summary.length,language+' '+id);
            assert.deepEqual(deckGuide.roles[id],{name,initialFaction:roleFaction(id),brief,nativeSkills});
            for (const skill of nativeSkills) native.add(skill);
        }
        assert.deepEqual(Object.keys(deckGuide.skills),skillIndex.keys.filter(id=>native.has(id)));
        for (const [id,{name,trigger,brief,effect}] of Object.entries(skills)) {
            assert.ok(brief.trim() && brief.length<effect.length,language+' '+id);
            if (!native.has(id)) continue;
            const entry=deckGuide.skills[id];
            for (const part of [name,trigger,brief]) assert.ok(entry.includes(part),language+' '+id);
            assert.ok(!entry.includes(effect));
        }
    }
});

test('a private gift never changes the public deck across seats, windows or faction changes',async t=>{
    let tools;
    const request=mockDecisionRequest(t,body=>tools=body.tools.map(t=>t.function));
    const deck={guard:0,miracle_merchant:1,awakened_lonely_maiden:1,werewolf:2,villager:3};
    for (const language of languages) {
        const {roles,skills}=catalogFor(language);
        const pair=player([{action:'pass'}]),hand=pair.self.current_game,board=pair.room.current_game;
        const read=()=>request(pair,[],false,'',{language});
        board.configuration.deck=deck;
        board.phase='night_actions';
        Object.assign(hand,{role:'villager',dealt_role:'villager'});
        const {deckGuide}=await read();
        assert.deepEqual(Object.keys(deckGuide.roles),['villager','werewolf','miracle_merchant','awakened_lonely_maiden']);
        assert.deepEqual(Object.keys(deckGuide.skills),['wolf_attack','self_destruct','grant_skill','choose_idol']);
        const gift={skill:'protect',skill_instance_id:'98',source:{origin:'granted',seat:6}};
        hand.skills=[{...gift,remaining:1}];
        pair.self.actions=[{action:'use_skill',...gift,min_targets:1,max_targets:1,candidates:[1,3]}];
        const active=await read();
        assert.deepEqual(active.deckGuide,deckGuide);
        assert.deepEqual(active.private.skills,[{...gift,source:{origin:'granted'},remaining:1}]);
        assert.deepEqual(active.options[0].source,{origin:'granted'});
        assert.ok(tools[0].description.includes(skills.protect.effect));

        board.window_id='9';
        board.phase='exile_vote';
        pair.self.actions=[{action:'vote',candidates:[3,null]}];
        hand.skills[0].remaining=0;
        const spent=await read();
        assert.deepEqual(spent.deckGuide,deckGuide);
        assert.equal(spent.private.skills[0].rule,skills.protect.effect);
        assert.equal(spent.private.skills[0].remaining,0);
        assert.ok(!JSON.stringify(tools).includes(skills.protect.effect));

        const other=player(pair.self.actions);
        other.room.current_game=board;
        Object.assign(other.self.current_game,{seat:3,role:'awakened_lonely_maiden',dealt_role:'awakened_lonely_maiden',
            observed_role:'werewolf',faction:2,idol:0});
        const changed=await request(other,[],false,'',{language});
        assert.deepEqual(changed.deckGuide,deckGuide);
        assert.equal(changed.deckGuide.roles.awakened_lonely_maiden.initialFaction,1);
        assert.equal(changed.private.faction,2);
        assert.equal(changed.objective,translator(language)('groupGoal'));
        assert.equal(changed.roleRule,roles.awakened_lonely_maiden.summary);
        assert.equal(changed.referencePlay,roles.awakened_lonely_maiden.play);
        assert.deepEqual(changed.private.skills,[]);
        assert.ok(!JSON.stringify(changed).includes(skills.protect.effect));

        other.self.current_game.role='werewolf';
        const transformed=await request(other,[],false,'',{language});
        assert.deepEqual(transformed.deckGuide,deckGuide);
        assert.equal(transformed.roleRule,roles.werewolf.summary);
        assert.equal(transformed.referencePlay,roles.werewolf.play);
    }
});

test('copying a regular wolf grants a private extra attack outside the deck guide',async t=>{
    let tools;
    const request=mockDecisionRequest(t,body=>tools=body.tools.map(t=>t.function));
    const attack={skill:'awakened_attack',skill_instance_id:'8',source:{origin:'copied',seat:0}};
    for (const language of languages) {
        const {roles,skills}=catalogFor(language);
        const pair=player([{action:'pass'}]);
        const board=pair.room.current_game;
        board.configuration.deck={awakened_hidden_wolf:1,werewolf:1,villager:3};
        board.phase='night_actions';
        const hand=pair.self.current_game;
        Object.assign(hand,{role:'awakened_hidden_wolf',dealt_role:'awakened_hidden_wolf',faction:2});
        const read=()=>request(pair,[],false,'',{language});
        const {deckGuide}=await read();
        assert.ok(!('awakened_attack' in deckGuide.skills));
        Object.assign(hand,{copy_source:0,observed_role:'werewolf',skills:[{...attack,enhanced:false,remaining:1}]});
        const copied=await read();
        assert.deepEqual(copied.deckGuide,deckGuide);
        assert.equal(copied.roleRule,roles.awakened_hidden_wolf.summary);
        assert.equal(copied.referencePlay,roles.awakened_hidden_wolf.play);
        assert.equal(copied.private.skills[0].rule,skills.awakened_attack.effect);
        assert.deepEqual(copied.private.skills[0].source,attack.source);
        pair.self.actions=[{action:'use_skill',...attack,min_targets:1,max_targets:1,candidates:[1,3]}];
        const active=await read();
        assert.deepEqual(active.deckGuide,deckGuide);
        assert.equal(active.private.skills[0].rule,undefined);
        assert.ok(tools[0].description.includes(skills.awakened_attack.effect));
        assert.ok(tools[0].description.includes(translator(language)('normalAttack')));
    }
});

test('copying Fox survival leaves a wolf with its original victory condition',async t=>{
    const request=mockDecisionRequest(t);
    const pair=player([{action:'vote',candidates:[0,1,null]}]);
    pair.room.current_game.phase='exile_vote';
    pair.room.current_game.configuration.deck={awakened_hidden_wolf:1,cursed_fox:1,villager:3};
    Object.assign(pair.self.current_game,{role:'awakened_hidden_wolf',dealt_role:'awakened_hidden_wolf',faction:2,
        skills:[{skill:'cursed_fox_survival',skill_instance_id:'9',source:{origin:'copied',seat:0}}]});
    for (const language of languages) {
        const view=await request(pair,[],false,'',{language});
        assert.equal(view.objective,translator(language)('groupGoal'));
        assert.match(view.private.skills[0].rule,/咒狐|呪狐陣営|Cursed Fox faction/);
        assert.match(view.deckGuide.skills.cursed_fox_survival,/咒狐阵营|咒狐陣營|呪狐陣営|living Cursed Foxes/);
    }
});

test('private instance exceptions stay visible when only a different copy can act',async t=>{
    let tools;
    const request=mockDecisionRequest(t,body=>tools=body.tools.map(t=>t.function));
    const pair=player([{action:'use_skill',skill:'protect',skill_instance_id:'2',min_targets:1,max_targets:1,candidates:[1,3]}]);
    pair.room.current_game.phase='night_actions';
    pair.self.current_game.skills=[
        {skill:'protect',skill_instance_id:'1',enhanced:true},
        {skill:'protect',skill_instance_id:'2',enhanced:false},
        {skill:'pure_white_inspection',skill_instance_id:'3',enhanced:true},
        {skill:'awakened_attack',skill_instance_id:'4',enhanced:true},
        {skill:'awakened_attack',skill_instance_id:'5',enhanced:false},
    ];
    for (const language of languages) {
        const t=translator(language);
        const view=await request(pair,[],false,'',{language});
        const modifier=id=>view.private.skills.find(s=>s.skill_instance_id===id).modifier;
        assert.equal(modifier('1'),t('enhancedGuard').trimEnd());
        assert.equal(modifier('2'),undefined);
        assert.equal(modifier('3'),t('nonlethalInspection').trimEnd());
        assert.equal(modifier('4'),t('piercingAttack').trimEnd());
        assert.equal(modifier('5'),t('normalAttack').trimEnd());
        assert.ok(!tools[0].description.includes(t('enhancedGuard').trimEnd()));
    }
});

test('held skills share only the full base effect across inactive, active and reply windows',async t=>{
    let tools;
    const request=mockDecisionRequest(t,body=>tools=body.tools.map(t=>t.function));
    for (const language of languages) {
        const {skills}=catalogFor(language);
        const pair=player([{action:'pass'}]);
        const board=pair.room.current_game;
        board.configuration.deck={seer:1,hunter:1,werewolf:2,villager:3};
        board.phase='night_actions';
        const inspect={skill:'inspect_alignment',skill_instance_id:'1'};
        const gift={skill:'inspect_alignment',skill_instance_id:'2',source:{origin:'granted',seat:5}};
        const shot={skill:'shoot',skill_instance_id:'3'};
        pair.self.current_game.skills=[
            {...inspect,previous_targets:[3]}, {...gift,remaining:1},
            {...shot,source:{origin:'copied',seat:0}}, {skill:'protect',skill_instance_id:'4',source:{origin:'borrowed'},enhanced:true},
        ];
        const read=async ()=>{
            const view=await request(pair,[],false,'',{language});
            const wire=JSON.stringify([view,tools]);
            for (const id of ['inspect_alignment','shoot','protect'])
                assert.equal(wire.split(skills[id].effect).length-1,1,language+' '+id);
            return view;
        };
        const first=await read();
        assert.deepEqual(first.private.skills.map(s=>s.rule),[skills.inspect_alignment.effect,undefined,skills.shoot.effect,skills.protect.effect]);
        assert.equal(first.private.skills[3].enhanced,true);
        const use={action:'use_skill',min_targets:1,max_targets:1};
        pair.self.actions=[{...use,...inspect,candidates:[1,4]},{...use,...gift,candidates:[3,5]}];
        const active=await read();
        assert.deepEqual(active.deckGuide,first.deckGuide);
        assert.deepEqual(active.private.skills[0].previous_targets,[3]);
        assert.equal(active.private.skills[1].remaining,1);
        assert.deepEqual(tools.map(t=>t.parameters.properties.targets.items.enum),[[1,4],[3,5]]);
        assert.ok(tools[0].description.includes(skills.inspect_alignment.effect));
        assert.ok(tools[1].description.includes(tools[0].name));

        board.phase='death_skill';
        pair.self.actions=[{...decision('9'),...shot}];
        const reply=await read();
        assert.deepEqual(reply.deckGuide,first.deckGuide);
        assert.equal(tools[0].name,'reply_9');
        assert.ok(tools[0].description.includes(skills.shoot.effect));
        assert.equal(reply.private.skills[2].rule,undefined);
    }
});

import assert from 'node:assert/strict';
import test from 'node:test';
import { languages, browserLanguage, dictionaries, translator } from '../../src/i18n/index.ts';
import { prompts } from '../../src/i18n/prompts.ts';
import { setLanguage, uiLanguage } from '../../src/i18n/ui.ts';
import { catalogFor } from '../../src/data/catalog.ts';
import { GameMemory } from '../../src/ai/game-memory.ts';
import { WindowState } from '../../src/ai/seat-state.ts';
import { checkpoint, restoreMemory } from '../../src/ai/decision-recovery.ts';
import { ProfileLock, recoverableSeats } from '../../src/ai/profile-lock.ts';
import { recallPage, recallQuery, recallVisible } from '../../src/ai/context/recall.ts';
import { toolInput, parseToolInput } from '../../src/ai/tool-input.ts';
import { correctDecision } from '../../src/ai/decision-feedback.ts';
import { judgeEvent, knowledgeText, submissionText } from '../../src/ui/judge-events.ts';
import { mockDecisionRequest, player, decision } from './fixtures.mjs';

test('browser language priority, script overrides, region variants and invalid preferences',()=>{
    for (const [list,choice] of [
        [['fr','zh-Hans-TW'],'zh-Hans'],[['zh-Hant-CN'],'zh-Hant'],[['zh-MO'],'zh-Hant'],
        [['zh-HK'],'zh-Hant'],[['zh-TW'],'zh-Hant'],[['zh-SG'],'zh-Hans'],[['zh'],'zh-Hans'],
        [['bad_tag','fr-FR','en-GB','ja-JP'],'en'],[['ja-JP','en'],'ja'],[['de'],'zh-Hans'],[[],'zh-Hans'],
    ]) assert.equal(browserLanguage(list),choice);
    assert.equal(translator('en')('host',{name:'{name}望月'}),'Host {name}望月');
});

function mockLanguageEnvironment(t) {
    const previous=uiLanguage();
    const storage=Object.getOwnPropertyDescriptor(globalThis,'localStorage');
    globalThis.document={documentElement:{}};
    Object.defineProperty(globalThis,'localStorage',{configurable:true,writable:true,value:{setItem(){}}});
    t.after(()=>{
        setLanguage(previous);
        delete globalThis.document;
        if (storage) Object.defineProperty(globalThis,'localStorage',storage);
        else delete globalThis.localStorage;
    });
}

test('four concurrent seats keep their own model language under every UI preference',async t=>{
    const requests=[];
    const request=mockDecisionRequest(t,body=>requests.push(body));
    mockLanguageEnvironment(t);
    for (const ui of languages) {
        setLanguage(ui);
        requests.length=0;
        await Promise.all(languages.map((language,i)=>{
            const pair=player([decision(String(i+1))]);
            pair.self.current_game.skills=[{skill:'inspect_alignment',skill_instance_id:'2'}];
            pair.room.current_game.configuration.deck={seer:1,werewolf:2};
            return request(pair,[],false,'',{language,notes:[{id:1,text:'望月 · original'}]});
        }));
        assert.equal(requests.length,4);
        const descriptions=new Set();
        for(const [i,language] of languages.entries()){
            const body=requests.find(r=>r.messages.some(m=>m.role==='user' && JSON.stringify(m).includes(dictionaries[language].messages.evidenceGuide)));
            assert.ok(body,ui+' / '+language);
            const text=JSON.stringify(body.messages.find(m=>m.role==='system'));
            assert.ok(text.includes(prompts[language].systemLanguage.trim()));
            assert.match(text,/feedback\.transportIssues.*reason.*state.*corrections/);
            const user=body.messages.find(m=>m.role==='user').content;
            const view=JSON.parse(Array.isArray(user)?user[0].text:user);
            assert.equal(view.options[0].decision_id,String(i+1));
            const {roles,skills}=catalogFor(language);
            assert.equal(view.roleRule,roles.seer.summary);
            assert.equal(view.referencePlay,roles.seer.play);
            assert.equal(view.private.skills[0].rule,skills.inspect_alignment.effect);
            assert.ok(view.deckGuide.skills.inspect_alignment.includes(skills.inspect_alignment.brief));
            assert.ok(JSON.stringify(view.deckGuide).includes(roles.werewolf.name));
            assert.equal(view.notes[0].text,'望月 · original');
            assert.equal(view.roster[0].name,'三号');
            descriptions.add(body.tools[0].function.description);
        }
        assert.equal(descriptions.size,4);
        assert.equal(uiLanguage(),ui);
    }
});

test('new announcements and private reports localize independently for the table and hosted seat',async t=>{
    mockLanguageEnvironment(t);
    const request=mockDecisionRequest(t), pair=player([decision('1')]);
    const records=[
        {kind:'decision_choice',phase:'collaboration',decision_id:'2',target:0,helpers:[1,2],choice:'timeout',targets:[]},
        {kind:'skill_acquired',skill:'shoot',skill_instance_id:'8',source:{origin:'borrowed',seat:0},duration:'night'},
        {kind:'inheritance',target:0,role:'awakened_lonely_maiden',faction:3},
        {kind:'team_vote_acquired',lost_skills:true},
        {kind:'alchemy_wound',target:null},
        {kind:'skill_triggered',skill:'awakened_charm',skill_instance_id:'5'},
    ];
    pair.self.current_game.knowledge=records;
    const dawn={event:'bear_result',seq:'1',day:2,night:2,roared:false};
    for (const [index,ui] of languages.entries()) {
        setLanguage(ui);
        const {messages,roleText,skillText}=dictionaries[ui];
        const labels=records.map(knowledgeText);
        for (const [i,label] of [messages.noReplyInTime,messages.nightOnly,roleText.awakened_lonely_maiden.name,
            messages.packVoteReplacedSkills,messages.noHit,skillText.awakened_charm.name].entries())
            assert.ok(labels[i].includes(label),labels[i]);
        assert.ok(labels[2].includes(messages.cursedFox));
        assert.doesNotMatch(labels.join(' '),/undefined|\{\w+\}/);
        assert.ok(judgeEvent(dawn).text.includes(messages.noRoar));
        const language=languages[(index+1)%languages.length];
        const view=await request(pair,[{stream:'public',event:dawn}],false,'',{language});
        assert.ok(view.evidenceGuide.includes(prompts[language].bearGuide));
        assert.ok(view.knowledgeGuide.includes(prompts[language].inheritanceGuide));
        assert.ok(view.knowledgeGuide.includes(prompts[language].collaborationGuide));
        assert.deepEqual(view.private.knowledge,records);
    }
});

test('recall commands identify the same evidence without translating the source',()=>{
    const rows=[
        {source:'private',event:{kind:'skill_received',skill:'inspect_alignment',seq:'1',window_id:'9',seat:3}},
        {source:'public',event:{kind:'chat',seq:'2',text:'望月',seat:5}},
    ];
    for(const [i,language] of languages.entries()) {
        const {messages,skillText}=dictionaries[language];
        const page=query=>recallVisible(rows,query,undefined,[],language).entries;
        for(const query of [['3号','3號','seat 3','3番'][i],['窗口9','視窗9','window 9','枠9'][i],
            messages.giftQuery,skillText.inspect_alignment.name]) {
            assert.equal(page(query).length,1);
            assert.deepEqual(page(query),page('private#1'));
        }
        assert.deepEqual(page('望月'),page('public#2'));
        assert.equal(recallQuery(messages.electionQuery,language).election,true);
        assert.equal(recallQuery(messages.earlierQuery,language).earlier,true);
    }
});

test('localized skill recall covers uses and selections without duplicating anonymous gifts',()=>{
    const rows=[
        {stream:'public',event:{event:'public_skill_used',skill:'duel',seq:'1',actor:0,targets:[2]}},
        {stream:'private',event:{event:'knowledge',kind:'skill_choice',skill:'inspect_alignment',seq:'1',targets:[3]}},
        {stream:'private',event:{event:'knowledge',kind:'skill_choice',skill:'grant_skill',selected_skill:'poison',seq:'2'}},
        {stream:'private',event:{event:'knowledge',kind:'skill_received',skill:'poison',skill_instance_id:'5',seq:'3'}},
        {stream:'private',event:{event:'knowledge',kind:'skill_choice',skill:'poison',skill_instance_id:'5',seq:'4',
            source:{origin:'granted',seat:2},targets:[1]}},
    ];
    for (const language of languages) {
        const {skillText}=dictionaries[language];
        const lookup=query=>recallPage(rows,query,undefined,undefined,[],language).entries.map(row=>row.event);
        assert.deepEqual(lookup(skillText.duel.name),[rows[0].event]);
        assert.deepEqual(lookup(skillText.inspect_alignment.name),[rows[1].event]);
        assert.deepEqual(lookup(skillText.poison.name),[rows[2].event,rows[3].event]);
        assert.deepEqual(lookup('private#4')[0].source,{origin:'granted'});
        if (language==='en') {
            assert.deepEqual(lookup('duel'),lookup('Seat #0'));
            assert.equal(recallQuery('Election',language).election,true);
            assert.equal(recallQuery('Earlier',language).earlier,true);
        }
    }
});

test('exact English skill names never match longer skill IDs or result kinds',()=>{
    const rows=[
        {stream:'public',event:{event:'chat',text:'check poison tonight',seq:'1'}},
        {stream:'private',event:{event:'knowledge',kind:'skill_choice',skill:'poison',seq:'2'}},
        {stream:'private',event:{event:'knowledge',kind:'skill_choice',skill:'cooperative_poison',seq:'3'}},
        {stream:'private',event:{event:'knowledge',kind:'cooperative_poison_result',seq:'4'}},
        {stream:'private',event:{event:'knowledge',kind:'skill_choice',skill:'awakened_shoot',seq:'5'}},
    ];
    const lookup=query=>recallPage(rows,query,undefined,undefined,[],'en').entries.map(row=>row.event.seq);
    assert.deepEqual(lookup('Poison'),['2']);
    assert.deepEqual(lookup('poison'),['1','2']);
    assert.deepEqual(lookup('shoot'),[]);
    assert.deepEqual(lookup('joint poison'),['3']);
    assert.deepEqual(lookup('cooperative_poison'),['3','4']);
    assert.deepEqual(lookup('private#4'),['4']);
});

test('a filtered recall keeps the full keyword past a shared Unicode prefix',()=>{
    const prefix='a'+'🌕'.repeat(50);
    const rows=['查到狼','查到好人'].map((suffix,i)=>({stream:'public',
        event:{event:'chat',channel:'game',seq:String(i+1),text:prefix+suffix}}));
    const query=rows[0].event.text;
    const page=recallPage(rows,{query,channel:'game'});
    assert.deepEqual(page.entries.map(row=>row.event.seq),['1']);
    assert.deepEqual(page,recallPage(rows,query));
});

test('ballots and submitted skills follow the UI while validation and late receipts follow the seat',t=>{
    mockLanguageEnvironment(t);
    setLanguage('en');
    const ballot={event:'ballots',kind:'sheriff',round:1};
    assert.equal(judgeEvent(ballot).text,'Ballots for the Sheriff Revote');
    assert.equal(submissionText({action:'use_skill',skill:'duel',targets:[1,2]}),'Duel, Target #1, #2');
    setLanguage('zh-Hans');
    assert.equal(judgeEvent(ballot).text,'警长重投 公开票型');
    const en=translator('en');
    const def=toolInput({action:'use_skill',candidates:[1],min_targets:1,max_targets:1,helpers:[2],helper_count:1},[],undefined,en);
    assert.match(parseToolInput(def,null,false,en).error,/fields targets, helpers/);
    const error=parseToolInput(def,{targets:[3],helpers:[4]},false,en).error;
    assert.match(error,/targets\[0\].*\. helpers\[0\]/);
    assert.doesNotMatch(error,/[，。、]/);
    const step={batchId:'a',index:0,state:'unconfirmed',args:{targets:[3],helpers:[4]}};
    const entry={kind:'automatic',window:'3',reason:'Timeout',steps:[step]};
    const result=correctDecision(entry,{...entry,automatic:true},step,{state:'failed',code:'invalid_target'},'Pass',en);
    assert.match(result.feedback.detail,/^Timeout, Pass, invalid_target .*targets=\[3\], helpers=\[4\]/);
});

test('a restored batch retains its own recall grammar and feedback language',()=>{
    const saved=checkpoint(new GameMemory('scope','ja'),new WindowState('42'));
    const memory=restoreMemory('scope',structuredClone(saved),undefined,{language:'en'});
    assert.equal(memory.language,'ja');
    const query=dictionaries.ja.messages.earlierQuery;
    assert.equal(recallQuery(query,memory.language).earlier,true);
    assert.equal(memory.text('noteIDExpired'),dictionaries.ja.messages.noteIDExpired);
});

test('a hosted profile is pinned across disconnect, reload and changes in another tab until settlement',t=>{
    const store=new Map();
    globalThis.localStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
    t.after(()=>delete globalThis.localStorage);
    const p=player();
    const old={id:'a',revision:'first',language:'ja',apiKey:'secret-key'};
    const next={...old,revision:'second',language:'en',apiKey:'new-key'};
    let lock=new ProfileLock();
    p.room.running=false;
    lock.observe(p,'server','user',old);
    p.room.running=true;
    lock.observe(p,'server','user',old);
    assert.equal(lock.matches(next),false);
    lock=new ProfileLock();
    lock.observe(p,'server','user',next);
    assert.equal(lock.matches(old),true);
    assert.equal(lock.matches(next),false);
    assert.doesNotMatch(JSON.stringify([...store]),/secret-key|new-key/);
    for (const raw of ['bad JSON',null,JSON.stringify({scope:'another game',revision:'second'})]) {
        store.set([...store.keys()][0],raw);
        const rehost=new ProfileLock();
        rehost.observe(p,'server','user',next);
        assert.equal(rehost.matches(next),false);
    }
    p.room.running=false;
    lock.observe(p,'server','user',old);
    assert.equal(lock.active,false);
    assert.equal(store.size,0);
    p.room.running=true;
    p.room.game_id='8';
    localStorage.setItem=()=>{throw new Error('quota');};
    lock.observe(p,'server','user',next);
    assert.equal(lock.matches(next),true);
    assert.equal(lock.matches(old),false);
    const reloaded=new ProfileLock();
    reloaded.observe(p,'server','user',old);
    assert.equal(reloaded.matches(old),false);
});

test('a reconnecting pre-deal tab cannot overwrite the revision that started the game',t=>{
    const store=new Map();
    globalThis.localStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
    t.after(()=>delete globalThis.localStorage);
    const pair=player();
    const first={id:'a',revision:'first',language:'ja',apiKey:'old-key'};
    const next={...first,revision:'second',language:'en',apiKey:'new-key'};
    const stale=new ProfileLock(), active=new ProfileLock();
    pair.room.running=false;
    stale.observe(pair,'server','identity',first);
    active.observe(pair,'server','identity',next);
    pair.room.running=true;
    active.observe(pair,'server','identity',next);
    const pinned=[...store];
    stale.observe(pair,'server','identity',first);
    assert.equal(stale.matches(first),false);
    assert.equal(stale.language,'en');
    assert.deepEqual([...store],pinned);
    const reloaded=new ProfileLock();
    reloaded.observe(pair,'server','identity',next);
    assert.equal(reloaded.matches(next),true);
    assert.equal(reloaded.matches(first),false);
});

test('a missing profile exposes only automatic recovery for an authenticated seat of this game',t=>{
    const slot=JSON.stringify(['lycan:bot','server','a']);
    const credentials={recordingKey:'identity',token:'a'.repeat(64),user_id:'22'};
    const store=new Map();
    globalThis.sessionStorage={length:1,key:()=>slot,getItem:k=>k===slot ? JSON.stringify(credentials) : null};
    globalThis.localStorage={getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v),removeItem:k=>store.delete(k)};
    t.after(()=>{delete globalThis.sessionStorage;delete globalThis.localStorage;});
    const p=player(),lock=new ProfileLock();
    Object.assign(p.room,{room_id:'12',running:false,members:[{user_id:'22',seat:2,name:'望月'}]});
    const profile={id:'a',revision:'one',provider:'deepseek',language:'ja',apiKey:'test-key'};
    lock.observe(p,'server','identity',profile);
    p.room.running=true;
    lock.observe(p,'server','identity',profile);
    const [recovery]=recoverableSeats('server',p,new Set());
    assert.equal(recovery.language,'ja');
    assert.equal(recovery.apiKey,'');
    assert.equal(lock.matches(recovery),false);
    assert.equal(recoverableSeats('server',p,new Set(['a'])).length,0);
    assert.equal(recoverableSeats('other',p,new Set()).length,0);
    p.room.game_id='9';
    assert.equal(recoverableSeats('server',p,new Set()).length,0);
});

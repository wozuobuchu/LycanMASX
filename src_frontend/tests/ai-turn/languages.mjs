import assert from 'node:assert/strict';
import test from 'node:test';
import { languages, browserLanguage, dictionaries, translator } from '../../src/i18n/index.ts';
import { setLanguage, uiLanguage } from '../../src/i18n/ui.ts';
import { catalogFor } from '../../src/data/catalog.ts';
import { GameMemory, WindowState } from '../../src/ai/seat-state.ts';
import { checkpoint, restoreMemory } from '../../src/ai/decision-recovery.ts';
import { ProfileLock, recoverableSeats } from '../../src/ai/profile-lock.ts';
import { recallQuery, recallVisible } from '../../src/ai/context/recall.ts';
import { mockDecisionRequest, player, decision } from './fixtures.mjs';

test('browser language priority, script overrides, region variants and invalid preferences',()=>{
    for (const [list,choice] of [
        [['fr','zh-Hans-TW'],'zh-Hans'],[['zh-Hant-CN'],'zh-Hant'],[['zh-MO'],'zh-Hant'],
        [['zh-HK'],'zh-Hant'],[['zh-TW'],'zh-Hant'],[['zh-SG'],'zh-Hans'],[['zh'],'zh-Hans'],
        [['bad_tag','fr-FR','en-GB','ja-JP'],'en'],[['ja-JP','en'],'ja'],[['de'],'zh-Hans'],[[],'zh-Hans'],
    ]) assert.equal(browserLanguage(list),choice);
    assert.equal(translator('en')('host',{name:'{name}望月'}),'Host {name}望月');
});

test('four concurrent seats keep their own model language under every UI preference',async t=>{
    const requests=[];
    const request=mockDecisionRequest(t,body=>requests.push(body));
    const previous=uiLanguage();
    globalThis.document={documentElement:{}};
    Object.defineProperty(globalThis,'localStorage',{configurable:true,writable:true,value:{setItem(){}}});
    t.after(()=>{setLanguage(previous);delete globalThis.document;delete globalThis.localStorage;});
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
            const {messages}=dictionaries[language];
            const text=JSON.stringify(body.messages.find(m=>m.role==='system'));
            assert.ok(text.includes(messages.systemLanguage.trim()));
            const user=body.messages.find(m=>m.role==='user').content;
            const view=JSON.parse(Array.isArray(user)?user[0].text:user);
            assert.equal(view.options[0].decision_id,String(i+1));
            const {roles,skills}=catalogFor(language);
            assert.equal(view.roleRule,roles.seer.summary);
            assert.equal(view.referencePlay,roles.seer.play);
            assert.equal(view.private.skills[0].rule,skills.inspect_alignment.effect);
            assert.ok(JSON.stringify(view.deckGuide).includes(roles.werewolf.name));
            assert.equal(view.notes[0].text,'望月 · original');
            assert.equal(view.roster[0].name,'三号');
            descriptions.add(body.tools[0].function.description);
        }
        assert.equal(descriptions.size,4);
        assert.equal(uiLanguage(),ui);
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

test('a restored batch retains its own recall grammar and feedback language',()=>{
    const saved=checkpoint(new GameMemory('scope','ja'),new WindowState('42'));
    const memory=restoreMemory('scope',structuredClone(saved),undefined,'en');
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

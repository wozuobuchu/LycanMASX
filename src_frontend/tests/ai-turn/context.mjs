import assert from 'node:assert/strict';
import test from 'node:test';
import * as ui from '../../src/ui/catalog.ts';
import { skills } from '../../src/data/catalog.ts';
import { decisionBasis } from '../../src/ai/context/basis.ts';
import { evidenceLimit, evidenceWaters, historyAtDecision } from '../../src/protocol/history.ts';
import { recallPage } from '../../src/ai/context/recall.ts';
import { observation } from '../../src/ai/turn.ts';
import { campaignEvidence } from '../../src/protocol/snapshot-evidence.ts';
import { Recordings } from '../../src/storage/recordings.ts';
import { player, inspect, decision, ballotCall, mockDecisionRequest } from './fixtures.mjs';

test('seat recall pages independent streams, labels observable windows and preserves election boundaries',()=>{
    const p=player(), board=p.room.current_game;
    board.participants[0].user_id='30';
    const publicRow=event=>({stream:'public',event});
    const rows=Array.from({length:105},(_,i)=>publicRow({event:'chat',channel:'game',seat:3,text:'发言'+i,seq:String(i+1)}));
    rows.push(...rows.slice(0,29).map(row=>({stream:'private',event:{...row.event,channel:'faction'}})));
    const framesForPage=Array.from({length:38},(_,i)=>({version:String(i+1),window:'8'}));
    let cursor;
    const seen=new Set();
    do {
        const page=recallPage(rows,'3号',cursor,framesForPage);
        assert.ok(page.entries.length+page.snapshots.length<=24);
        for(const {source,event} of page.entries) {
            const id=source+event.seq;assert.ok(!seen.has(id));seen.add(id);
        }
        for(const frame of page.snapshots) {
            const id='snapshot'+frame.version;assert.ok(!seen.has(id));seen.add(id);
        }
        cursor=page.next;
    } while(cursor);
    assert.equal(seen.size,172);
    const firstKeyword=recallPage(rows,'发言');
    const olderKeyword=recallPage(rows,'发言',firstKeyword.next);
    assert.equal(olderKeyword.entries.length,24);
    assert.ok(olderKeyword.entries.every(r=>BigInt(r.event.seq)<BigInt(firstKeyword.next[r.source])));
    const events=[{seq:'22',event:'death',seat:1},{seq:'23',event:'window_opened',window_id:'8'},
        {seq:'24',event:'card_revealed',seat:3,role:'bear'},{seq:'26',event:'death',seat:0}].map(publicRow);
    assert.deepEqual(inspect(p,events,'窗口8').recalled.map(r=>r.event.seq),['23','24']);
    assert.equal(inspect(p,events,'public#26').recalled[0].event.observed_window,null);
    assert.equal(inspect(p,events,'public#22').recalled[0].event.observed_window,null);
    assert.equal(inspect(p,events).roster[0].user_id,'30');
    const joined=publicRow({seq:'27',event:'member_joined',user_id:'90'});
    const transferred=publicRow({seq:'28',event:'host_changed',user_id:'30'});
    assert.equal(inspect(p,[joined,transferred],'3号').recalled[0].event.user_id,'30');
    assert.equal(decisionBasis(p,events),decisionBasis(p,[...events,joined]));
    assert.notEqual(decisionBasis(p,events),decisionBasis(p,[...events,publicRow({seq:'27',event:'member_left',user_id:'30'})]));
    const frames=[['5','10',[1,2,3]],['5','11',[1,3]],['16','12',[4]]]
        .map(([window,version,candidates])=>({window,version,candidates,phase:'sheriff_signup'}));
    const changes=campaignEvidence(frames);
    assert.deepEqual(changes.map(r=>[r.signupWindow,r.added,r.removed]),[['5',undefined,undefined],['5',[],[2]],['16',undefined,undefined]]);
});

test('snapshot lookup reports an archive gap and returns the seat’s in-memory evidence up to its decision',async()=>{
    const p=player(); p.room.version='9';
    const archive=new Recordings('ws://local','mock-registration','22','1');
    const frames=[{version:'8',window:'8',phase:'sheriff_speech',night:1,candidates:[3]},
        {version:'10',window:'8',phase:'sheriff_speech',night:1,candidates:[]}];
    const lookup=await archive.evidence(p,frames,'8');
    assert.equal(lookup.gap,true);
    assert.deepEqual(lookup.frames,[frames[0]]);
    p.room.version='11';
    assert.deepEqual((await archive.evidence(p,frames,'8','9')).frames,[frames[0]]);
    assert.deepEqual((await archive.evidence(p,frames,'8')).frames,frames);
});

test('the model receives each recall page once, including snapshots, retries and restored cursors',async t=>{
    const request=mockDecisionRequest(t), p=player([decision('1')]);
    const rows=Array.from({length:30},(_,i)=>({stream:'public',event:{event:'chat',window_id:'8',seq:String(i+1),text:'原话'+i}}));
    const frames=[{window:'8',version:'17',candidates:[1,3]}];
    const query='窗口8', page={query,gap:true,...recallPage(rows,query,undefined,frames)};
    const step=value=>({tool:'recall',state:'success',value});
    const changes=frames.map(frame=>({...frame,signupWindow:'8'}));
    const feedback={window:'8',steps:[step({query:'警选',gap:false,...recallPage(rows,'警选',undefined,changes)}),
        step(page),{tool:'append_note',state:'success'}]};
    for(const receipt of [feedback,{...JSON.parse(JSON.stringify(feedback)),detail:'请求超时'}]){
        const view=await request(p,[],true,query,{feedback:receipt,page});
        assert.equal('recalled' in view,false);
        assert.equal('recalledSnapshots' in view,false);
        assert.deepEqual(view.feedback,JSON.parse(JSON.stringify(receipt)));
        assert.deepEqual(view.recallPage,{query,hasEarlier:true,nextBefore:page.next});
        assert.equal(view.historyGap,true);
    }
    const automatic={window:'8',automatic:true,steps:[{tool:'pass',state:'success'}],modelBeforeAutomatic:feedback};
    const afterPass=await request(p,[],true,query,{feedback:automatic,page});
    assert.deepEqual(afterPass.feedback,JSON.parse(JSON.stringify(automatic)));
    assert.equal('recalled' in afterPass,false);
    assert.equal('recalledSnapshots' in afterPass,false);
    assert.deepEqual(afterPass.recallPage.nextBefore,page.next);
    const older={query,gap:true,...recallPage(rows,query,page.next,frames)};
    const otherFrames={...page,snapshots:[{...frames[0],version:'16'}]};
    for(const steps of [[{tool:'append_note',state:'success'}],[step(older)],[step(otherFrames)],[{...step(page),state:'failed'}]]){
        const view=await request(p,[],true,query,{feedback:{window:'8',steps},page});
        assert.deepEqual(view.recalled,page.entries);
        assert.deepEqual(view.recalledSnapshots,page.snapshots);
        assert.deepEqual(view.recallPage.nextBefore,page.next);
    }
});

test('automatic fallback and next-window retries leave prior hits to memory and omit past snapshots',async t=>{
    const request=mockDecisionRequest(t), p=player([decision('1')]);
    const query='窗口7', rows=[{stream:'public',event:{event:'chat',window_id:'7',seq:'1',text:'只出现一次的原话'}}];
    const page={query,gap:false,...recallPage(rows,query,undefined,[{window:'7',version:'13'}])};
    const steps=[{tool:'recall',state:'success',value:page},{tool:'append_note',state:'success'}];
    const before={window:'7',steps,detail:'厂商请求失败'};
    const automatic={window:'7',steps,automatic:true,detail:'本席保持沉默',modelBeforeAutomatic:before};
    const retry=JSON.parse(JSON.stringify({window:'8',detail:'请求超时',previousBatch:automatic}));
    for(const feedback of [automatic,retry]){
        const original=structuredClone(feedback);
        const view=await request(p,[],false,'',{feedback,recentEvents:page.entries});
        const receipt=view.feedback.previousBatch ?? view.feedback;
        assert.deepEqual(receipt.steps,[{tool:'recall',state:'success'},steps[1]]);
        assert.deepEqual(view.recentEvents,page.entries);
        assert.equal(receipt.modelBeforeAutomatic.detail,before.detail);
        assert.equal(JSON.stringify(view).split(rows[0].event.text).length-1,1);
        assert.equal(JSON.stringify(view).split('"version":"13"').length-1,0);
        assert.deepEqual(feedback,original,'prompt compaction must not change saved feedback');
    }
});

test('a seat can find an earlier claim verbatim and revise it against a later paired report without learning hidden ballots or future cards',()=>{
    const p=player();
    const text='我查验过 6 号。'+'我坚持这个判断。'.repeat(18);
    const rows=[{stream:'public',event:{event:'chat',channel:'game',seat:3,seq:'1',text,window_id:'2'}}];
    const before=inspect(p,rows);
    for(let i=2;i<=102;i++) rows.push({stream:'public',event:{event:'window_opened',window_id:String(i),seq:String(i)}});
    rows.push({stream:'public',event:{event:'chat',channel:'game',seat:3,text:'我从未查验过 6 号。',seq:'103',window_id:'8'}});
    const report={target:6,paired_target:4,contains_wolf:true,window_id:'7'};
    p.self.current_game.knowledge=[report];
    rows.push({stream:'private',event:{event:'knowledge',seq:'1',...report}});
    const now=inspect(p,rows,'3号',{public:'1'}), pub=now.history[0];
    assert.equal(before.history[0].recent[0].text,text);
    assert.equal(pub.newCount,102);assert.ok(pub.earlierCount>64 && !JSON.stringify(pub).includes(text));
    assert.deepEqual(now.recalled.map(r=>[r.source,r.event.seq,r.event.text]),[['public','1',text],['public','103','我从未查验过 6 号。']]);
    assert.deepEqual(now.private.knowledge,[report]);assert.equal(now.recalled[0].event.window_id,'2');
    assert.ok(!JSON.stringify(now).includes('hidden-next') && !JSON.stringify(now).includes('"votes"'));
    assert.deepEqual(evidenceWaters(rows),{public:'103',private:'1'});
    p.room.public_seq='102';p.self.private_seq='0';
    assert.deepEqual(historyAtDecision(p,rows,[...rows,{stream:'public',event:{seq:'104',event:'game_ended'}}]),rows);
    const live = [rows[101],rows[102],rows[103]];
    const incompleteArchive = [...rows.slice(0,102),{stream:'private',event:{seq:'2',event:'knowledge',target:0}}];
    assert.deepEqual(historyAtDecision(p,live,incompleteArchive),rows,'recall preserves live-only evidence and excludes future private reports');
    assert.equal(inspect(p,rows,'窗口2').recalled[0].event.text,text);
    assert.deepEqual(inspect(p,rows,'private#1').recalled.map(r=>r.event),[{event:'knowledge',seq:'1',...report}]);
    const choice={kind:'skill_choice',skill:'cooperative_poison',skill_instance_id:'17',source:{origin:'role'},targets:[6],helpers:[0],day:0,night:1,window_id:'7'};
    p.self.current_game.knowledge=[choice];
    const ownEvent={event:'knowledge',seq:'2',...choice};
    const history=inspect(p,[...rows,{stream:'private',event:ownEvent}],'0号');
    assert.deepEqual(history.private.knowledge,[choice]);
    assert.deepEqual(history.recalled,[{source:'private',event:{...ownEvent,period:'night/1'}}]);
});

test('private decisions survive prompt history, recall and snapshot-only recovery',()=>{
    const p=player();
    const common={kind:'decision_choice',day:1,night:1,targets:[]};
    const records=[
        {...common,phase:'duel_pursuit',decision_id:'10',window_id:'4',choice:'accept',targets:[0]},
        {...common,phase:'duel_pursuit',decision_id:'11',window_id:'5',choice:'reject'},
        {...common,phase:'induced_explosion',decision_id:'12',window_id:'6',choice:'timeout'},
        {kind:'dream_activity',day:1,night:2,window_id:'7',target:0,acted:false},
        {...common,night:2,phase:'dream_execution',decision_id:'13',window_id:'7',choice:'accept'},
    ];
    const rows=records.map((record,i)=>({stream:'private',event:{...record,event:'knowledge',seq:String(i+1)}}));
    p.self.current_game.knowledge=records;
    const restored=inspect(p);
    assert.deepEqual(restored.private.knowledge,records);
    assert.match(restored.knowledgeGuide,/decision_choice.*timeout.*window_id.*dream_activity.*原选席.*acted.*实际梦游者/);
    const recent=inspect(p,rows).history.find(stream=>stream.source==='private').recent;
    assert.deepEqual(recent.map(row=>row.choice),['accept','reject','timeout',undefined,'accept']);
    const hits=inspect(p,rows,'窗口7').recalled;
    assert.deepEqual(hits,rows.slice(-2).map(({event})=>({source:'private',event:{...event,period:'night/2'}})));
    assert.doesNotMatch(JSON.stringify(inspect(player())),/decision_choice/);
});

test('only the recipient sees the same knowledge in the restored hand, recent history and recall',()=>{
    const p=player();
    const decision={kind:'decision_choice',targets:[]};
    const records=[
        {...decision,phase:'speech_order',choice:'counterclockwise',decision_id:'31'},
        {...decision,phase:'after_vote',choice:'reject',decision_id:'32',skill:'retaliate_against_voters',skill_instance_id:'1'},
        {...decision,phase:'collaboration',choice:'timeout',decision_id:'33',target:0,helpers:[2,3]},
        {kind:'skill_choice',automatic:true,skill:'choose_idol',skill_instance_id:'2',source:{origin:'role'},targets:[1]},
        {kind:'alchemy_wound',target:null},
        {kind:'skill_acquired',skill:'poison',skill_instance_id:'3',source:{origin:'borrowed',seat:0},duration:'night'},
        {kind:'skill_acquired',skill:'shoot',skill_instance_id:'4',source:{origin:'granted',seat:1},duration:'permanent'},
        {kind:'team_vote_acquired',lost_skills:false},
        {kind:'inheritance',target:1,role:'awakened_lonely_maiden',faction:3},
        {kind:'converted'},
        {kind:'dream_activity',target:0,acted:false},
        {kind:'skill_triggered',skill:'awakened_charm',skill_instance_id:'5'},
    ].map((record,i)=>({...record,day:1,night:i<2 ? 1 : 2,window_id:String(11+i)}));
    const reports=structuredClone(records);
    Object.assign(reports[2],{actor:9,approved:true,answers:['hidden'],source:{seat:9},targets:[9]});
    reports[3].source.actor=9;
    Object.assign(reports.at(-3),{actor:9,target:9,source:{seat:9}});
    Object.assign(reports.at(-2),{actor:9,targets:[9],source:{seat:9}});
    Object.assign(reports.at(-1),{target:9,targets:[9]});
    p.self.current_game.knowledge=reports;
    const rows=reports.map((record,i)=>({stream:'private',event:{...record,event:'knowledge',seq:String(i+1)}}));
    const expected=records.map((record,i)=>({...record,event:'knowledge',seq:String(i+1),period:i<2?'day/1':'night/2'}));
    const restored=inspect(p);
    assert.deepEqual(restored.private.knowledge,records);
    for (const key of ['decision_choice','speech_order','collaboration','automatic','alchemy_wound','skill_acquired',
        'team_vote_acquired','inheritance','skill_triggered']) assert.ok(restored.knowledgeGuide.includes(key),key);
    const current=inspect(p,rows);
    assert.deepEqual(current.history[1].recent,expected);
    assert.deepEqual(current.history[0].recent,[]);
    assert.deepEqual(inspect(p,rows,'0号').recalled.map(row=>row.event),[expected[2],expected[5],expected.at(-2)]);
    assert.deepEqual(inspect(p,rows,'3号').recalled.map(row=>row.event),[expected[2]]);
    assert.deepEqual(inspect(p,rows,'9号').recalled,[]);
    assert.deepEqual(inspect(p,rows,'private#12').recalled[0].event,expected.at(-1));
    assert.deepEqual(inspect(player()).private.knowledge,[]);
    assert.equal(inspect(player()).knowledgeGuide,undefined);
});

test('explosion history and recall show the invitee and accepted target without identifying the issuer',()=>{
    const invitation={event:'explosion_invitation',seq:'1',window_id:'11',target:0};
    const answer={event:'induced_explosion',seq:'2',window_id:'12',actor:0,target:2};
    const rows=[{...invitation,actor:9},answer].map(event=>({stream:'public',event:{...event,source:{seat:9},targets:[9]}}));
    const expected=[invitation,answer].map(event=>({...event,period:null}));
    assert.deepEqual(inspect(player(),rows).history[0].recent,expected);
    assert.deepEqual(recallPage(rows,'0号').entries.map(row=>row.event),expected);
    assert.deepEqual(recallPage(rows,'9号').entries,[]);
});

test('public dawn history is searchable by day without a window or private substitute details',()=>{
    const rows=[
        {event:'bear_result',seq:'1',day:1,night:1,roared:true,seat:9,targets:[8,10]},
        {event:'bear_result',seq:'2',day:2,night:2,roared:false},
        {event:'public_skill_used',seq:'3',skill:'awakened_charm',actor:0,targets:[],target:9},
    ].map(event=>({stream:'public',event}));
    const view=inspect(player(),rows);
    const [first,second,trigger]=view.history[0].recent;
    assert.deepEqual(first,{event:'bear_result',seq:'1',day:1,night:1,roared:true,period:'day/1'});
    assert.deepEqual(second,{...rows[1].event,period:'day/2'});
    assert.deepEqual(trigger,{event:'public_skill_used',seq:'3',skill:'awakened_charm',actor:0,targets:[]});
    assert.match(view.evidenceGuide,/bear_result.*awakened_charm/);
    assert.deepEqual(recallPage(rows,{query:'bear_result',period:'day/2'}).entries,[{source:'public',event:second}]);
    assert.deepEqual(recallPage(rows,'9号').entries,[]);
    assert.deepEqual(view.history[1].recent,[]);
});

test('each stream includes 32 short older excerpts, 16 full recent events and verbatim recall',()=>{
    const p=player();
    const rows=[];
    for (const stream of ['public','private']) {
        const prefix=(stream==='public'?'公':'私').repeat(31)+'🐺';
        for (let i=1;i<=50;i++) rows.push({stream,event:{seq:String(i),event:'chat',
            channel:stream==='public'?'game':'faction',text:prefix+'原文'+i}});
    }
    const view=inspect(p,rows);
    for (const {source,earlier,earlierCount,recent} of view.history) {
        const events=rows.filter(r=>r.stream===source).map(r=>r.event);
        assert.equal(earlierCount,34);
        assert.deepEqual(earlier.map(e=>e.seq),events.slice(2,34).map(e=>e.seq));
        const excerpt=(source==='public'?'公':'私').repeat(31)+'🐺';
        assert.ok(earlier.every(e=>e.text===excerpt && e.truncated===true));
        assert.deepEqual(recent,events.slice(34).map(e=>({...e,period:null})));
        assert.ok(recent.every(e=>e.text===excerpt+'原文'+e.seq));
        for (const seq of ['1','3']) {
            assert.deepEqual(inspect(p,rows,source+'#'+seq).recalled,[{source,event:{...events[Number(seq)-1],period:null}}]);
            assert.equal(events[Number(seq)-1].text,excerpt+'原文'+seq);
        }
    }
});

test('public changes and seat references use the full visible table and independent stream sequences',()=>{
    const p=player(), b=p.room.current_game;
    for(const [key,value] of [['sheriff',3],['badge_discarded',true],['bear_roared',true],['speech',{order:[2,3],index:0,current:2,next:3}]]){
        const old=decisionBasis(p,[]);b[key]=value;
        assert.notEqual(decisionBasis(p,[]),old,key);
    }
    assert.equal(inspect(p).public.badgeDiscarded,true);
    const events=[{event:'public_skill_used',targets:[3]}, {event:'vote_result',seats:[3]},
        {event:'ballots',votes:[{seat:1,target:3}]}, {event:'ballots',votes:[{seat:3,target:1}]},
        {event:'ballots',votes:[{seat:1,target:2,weight:3}]}];
    const rows=events.map((e,i)=>({stream:'public',event:{...e,seq:String(i+1)}}));
    assert.deepEqual(inspect(p,rows,'3号').recalled.map(r=>r.event.seq),['1','2','3','4']);
    assert.notEqual(decisionBasis(p,rows),decisionBasis(p,rows.slice(0,-1)));
});

test('localized role, trigger and skill labels never enter recall, the prompt or eligibility',t=>{
    const p=player();
    const skill='inspect_alignment', passive='detect_neighbor_wolf';
    p.room.current_game.configuration.rules.sheriff=true;
    p.room.current_game.configuration.rules.sheriff_badge_explosion='single';
    p.self.current_game.skills=[{skill,skill_instance_id:'12'}];
    const rows=[{stream:'private',event:{seq:'1',event:'knowledge',kind:'skill_received',skill}}];
    const query=skills[skill].name;
    const observe=()=>observation({pair:p,actions:[],rows,gap:false,remaining:20000,recall:query,feedback:''});
    const prompt=observe();
    const expected=recallPage(rows,query);
    assert.equal(expected.entries.length,1);
    for(const item of [ui.skills[skill],ui.skills[passive],ui.roles.seer,ui.badgeExplosion.modes]){
        const original={...item};
        t.after(()=>Object.assign(item,original));
    }
    for(const label of ['Inspect','自动触发','']){
        Object.assign(ui.skills[skill],{name:label,trigger:label});
        Object.assign(ui.skills[passive],{name:label,trigger:label});
        ui.roles.seer.name=label;
        ui.badgeExplosion.modes.single=label;
        assert.equal(ui.passiveSkills.has(skill),false);
        assert.equal(ui.passiveSkills.has(passive),true);
        assert.equal(observe(),prompt);
        assert.deepEqual(recallPage(rows,query),expected);
        assert.deepEqual(recallPage(rows,'受赠').entries,expected.entries);
    }
});

test('internal recovery markers are excluded even from nested prompt feedback',()=>{
    const p=player();
    const data={pair:p,actions:[],rows:[],gap:false,remaining:15000,recall:''};
    const step={...ballotCall,detail:'',state:'unconfirmed'};
    const feedback=s=>({window:'8',steps:[s],corrections:[s],previousBatch:{window:'7',steps:[s]},modelBeforeAutomatic:{window:'8',steps:[s]}});
    const clean=observation({...data,feedback:feedback(step)});
    const flags=feedback({...step,invalid:true,expiry:'deadline_passed',invalidated:true,transportFailure:true,transportIssue:'disconnected'});
    assert.equal(observation({...data,feedback:{...flags,requestFailed:true}}),clean);
    const issue={window:'7',batchId:'batch',index:1,tool:'speak',reason:'disconnected',state:'unconfirmed',detail:'checking'};
    const dirty={...issue,args:{text:'long speech'},transportIssue:'timeout',transportFailure:true,commandId:'cmd',private_stream_id:'77'};
    const projected=JSON.parse(observation({...data,feedback:{...flags,transportIssues:[dirty,null,{...issue,window:42}]}}));
    assert.deepEqual(projected.feedback.transportIssues,[issue]);
    assert.deepEqual(projected.feedback.steps,JSON.parse(clean).feedback.steps);
});

test('a trimmed prefix still determines observed windows, including gap repair at the same high water',()=>{
    const p=player();
    const rows=Array.from({length:750},(_,i)=>({stream:'public',event:{seq:String(i+1),event:'chat',channel:'game',text:'公开'}}));
    rows[0].event={event:'window_opened',window_id:'8',seq:'1'};
    rows[702].event={event:'death',seat:3,seq:'703'};
    const gap=rows.filter(row=>row.event.seq!=='40');
    const first=inspect(p,gap).history[0];
    assert.equal(first.earlier[0].observed_window,null);
    const repaired=inspect(p,rows).history[0];
    assert.equal(repaired.water,first.water);
    assert.equal(repaired.earlier[0].observed_window,'8');
    assert.equal(repaired.earlierCount,734);
    const lookup=inspect(p,rows,'窗口8');
    assert.deepEqual(lookup.history[0].earlier[0],{seq:'703',ref:'public#703'});
    assert.equal(lookup.recalled.find(row=>row.event.seq==='703').event.observed_window,'8');
    assert.equal(recallPage(rows,'public#703').entries[0].event.observed_window,'8');
});

test('recall freezes independent serial limits and never reads a newer archive after rehosting',()=>{
    const p=player();
    p.room.public_seq='18446744073709551615';
    p.self.private_seq='5';
    const row=(stream,seq,text)=>({stream,event:{seq,event:'chat',text}});
    const delivered=[row('public','0','delivered'),row('private','4','private')];
    const limit=evidenceLimit(p,delivered);
    assert.deepEqual(limit,{public:'0',private:'5'});
    p.room.public_seq='1';p.self.private_seq='6';
    const archive=[row('public','0','stale'),row('public','1','future'),row('private','5','archive'),row('private','6','future')];
    const visible=historyAtDecision(p,delivered,archive,limit);
    assert.deepEqual(visible.map(row=>row.event.text),['delivered','private','archive']);
    assert.equal(inspect(p,visible,'future').recalled.length,0);
});

test('the queued decision rechecks new chat and changed targets',()=>{
    const p=player([decision('1')]);
    const own=[{stream:'public',event:{seq:'2',event:'chat',channel:'game',sender:p.self.user_id}}];
    assert.notEqual(decisionBasis(p,own),decisionBasis(p,[]));
    const before=decisionBasis(p,own);
    p.self.actions[0].candidates=[0];
    assert.notEqual(decisionBasis(p,own),before);
});

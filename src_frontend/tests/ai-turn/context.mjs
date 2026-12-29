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

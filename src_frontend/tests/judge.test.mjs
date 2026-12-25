import assert from 'node:assert/strict';
import test from 'node:test';
import { RoomFeed } from '../src/protocol/feed.ts';
import { UINT64_MAX } from '../src/protocol/messages.ts';
import { observeClock } from '../src/ui/table/clock.ts';
import { JudgePlayback, observePlayback, publicCue, BULLETIN_MS } from '../src/ui/judge-playback.ts';
import { judgeEvent, knowledgeText, privateKnowledge, submissionText, turnResult } from '../src/ui/judge-events.ts';

function snapshot(feed, game, version, pub, priv = '0', period = {day:0, night:1}, stream = '4') {
    const stamp = {room_id:'7', game_id:game, version, public_seq:pub, remaining_ms:null};
    const previous = feed.pair;
    feed.snapshot({...stamp, event:'room_snapshot', members:[], configuration:{}, current_game:game && period});
    const pair = feed.snapshot({...stamp, event:'private_snapshot', user_id:'2', private_stream_id:stream, private_seq:priv, actions:[], chat:{}});
    return feed.publishSnapshot(previous, pair);
}
function batch(game, events, extra = {}) {
    return {room_id:'7', game_id:game, version:'2', stream:'public', event:'event_batch', water:events.at(-1).seq, events, ...extra};
}

function visibility(t) {
    const original=Object.getOwnPropertyDescriptor(globalThis,'document');
    const page=new EventTarget();
    Object.defineProperty(globalThis,'document',{value:page,configurable:true});
    t.after(()=>{if(original)Object.defineProperty(globalThis,'document',original);else delete globalThis.document;});
    return hidden=>{page.hidden=hidden;page.dispatchEvent(new Event('visibilitychange'));};
}

test('the table clock follows its current deadline across visibility changes and cleans up on handoff',t=>{
    const hide=visibility(t), shown=[];
    t.mock.timers.enable({apis:['Date','setTimeout'],now:0});
    t.mock.method(performance,'now',()=>Date.now());
    const stop=observeClock(2200.5,seconds=>shown.push(seconds));
    t.mock.timers.tick(201);
    assert.deepEqual(shown,[3,2]);
    hide(true);
    const previous=shown.length;
    t.mock.timers.tick(1400);
    assert.equal(shown.length,previous);
    hide(false);
    assert.equal(shown.at(-1),1);
    stop();
    const next=[];
    const done=observeClock(Date.now()+1000,s=>next.push(s));
    t.mock.timers.tick(1000);
    done();
    hide(true);hide(false);
    assert.equal(shown.length,previous+1);
    assert.deepEqual(next,[1,0]);
    observeClock(null,s=>next.push(s));
    assert.equal(next.at(-1),null);
});

test('hiding or detaching a table cancels queued banners and resumes only with fresh events',t=>{
    const hide=visibility(t),feed=new RoomFeed('7','2'),shown=[];
    t.mock.timers.enable({apis:['setTimeout']});
    snapshot(feed,'8','1','0');
    const stop=observePlayback(feed,item=>shown.push(item?.seq??null));
    const deaths=(...seqs)=>feed.receiveBatch(batch('8',seqs.map(seq=>({event:'death',seat:1,seq}))));
    deaths('1','2');
    assert.equal(shown.at(-1),'1');
    hide(true);
    deaths('3');
    snapshot(feed,'8','3','3');
    t.mock.timers.tick(BULLETIN_MS*3);
    assert.equal(shown.at(-1),null);
    hide(false);hide(false);
    deaths('4','5');
    assert.deepEqual(shown.filter(Boolean),['1','4']);
    stop();
    hide(true);hide(false);
    deaths('6');
    t.mock.timers.tick(BULLETIN_MS*3);
    assert.equal(shown.at(-1),null);
    assert.deepEqual(shown.filter(Boolean),['1','4']);
});

test('a visible table plays every live bulletin for two seconds across the opening snapshot and settlement', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const feed = new RoomFeed('7','2'), shown = [];
    const playback = new JudgePlayback(item => { if (item) shown.push(item); });
    snapshot(feed, null, '1', '0');
    const stop = feed.observeEvents(playback);
    const first = batch('8',[{event:'window_opened', phase:'night_actions', day:0, night:1, seq:'1'}]);
    feed.receiveBatch(first);
    assert.deepEqual(shown, []);
    assert.deepEqual(snapshot(feed,'8','2','1','0',{day:0,night:1,phase:'night_actions'}), [first]);
    assert.equal(shown[0].text,'第 1 夜 入夜 夜间行动');
    const events = [
        {event:'window_opened', phase:'night_actions', day:0, night:1},
        {event:'window_opened', phase:'sheriff_signup', day:1, night:1},
        {event:'public_skill_used', actor:0, skill:'duel', targets:[3]},
        {event:'card_revealed', seat:0, role:'knight'},
        {event:'death', seat:3}, {event:'death', seat:1},
        {event:'window_opened', phase:'last_words', speaker:3, day:1, night:1},
        {event:'game_ended', reason:'victory', winning_factions:[1]},
    ].map((e,i)=>({...e,seq:String(i+2)}));
    const live = batch('8', events);
    feed.receiveBatch(live);
    feed.receiveBatch(live);
    feed.receiveBatch({...live, event:'sync_batch'});
    const effects = ['night','window','sunrise','duel','reveal','out','out','speech','end'];
    for (const [i,effect] of effects.entries()) {
        assert.equal(shown.length,i+1);
        assert.equal(shown[i].motion,effect);
        if (effect === 'end') break; // Redeal while the old settlement animation is still on screen.
        t.mock.timers.tick(BULLETIN_MS-1);
        assert.equal(shown.length,i+1);
        t.mock.timers.tick(1);
    }
    assert.deepEqual(shown.slice(3,8).map(item=>item.seats),[[0,3],[0],[3],[1],[3]]);
    assert.equal(shown[2].text,'第 1 天 日出 上警报名');
    assert.equal(shown[4].role,'knight');
    assert.equal(shown[5].text,'3 号席 出局');
    assert.equal(shown[7].text,'遗言 3 号席');
    snapshot(feed,'8','3','9','0',null);
    assert.equal(shown[8].text,'好人 获胜');
    const next = batch('9',[first.events[0]],{version:'4'});
    feed.receiveBatch(next);
    snapshot(feed,'9','4','1');
    assert.equal(shown.at(-1).motion,'night');
    stop();
    playback.clear();
});

test('recovery, visibility and membership boundaries isolate public and private knowledge across rollover', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const feed = new RoomFeed('7','2'), shown = [];
    const playback = new JudgePlayback(item => { if (item) shown.push(item); });
    const last = String(UINT64_MAX);
    snapshot(feed,'8','1',last,last);
    let stop = feed.observeEvents(playback);
    const secret = batch('8',[{event:'knowledge', seq:'0', target:0, paired_target:2, contains_wolf:false}],
        {stream:'private', private_stream_id:'4'});
    feed.receiveBatch({...secret, private_stream_id:'3'});
    feed.receiveBatch({...secret, room_id:'6'});
    feed.receiveBatch(batch('8',[{event:'death',seat:0,seq:last}],{event:'sync_batch'}));
    feed.receiveBatch(secret);
    feed.receiveBatch(secret);
    feed.receiveBatch(batch('8',[{event:'death',seq:'0',seat:0}]));
    t.mock.timers.tick(BULLETIN_MS);
    assert.deepEqual(shown.map(x=>[x.stream,x.motion,x.seats]),[['private','knowledge',[0,2]],['public','out',[0]]]);
    assert.match(shown[0].text,/中无狼/);
    stop();
    playback.clear();
    feed.receiveBatch(batch('8',[{event:'death',seq:'1',seat:1}]));
    // The tab can return after a batch but before the server's next paired snapshot.
    stop = feed.observeEvents(playback);
    feed.receiveBatch(batch('8',[{event:'death',seq:'1',seat:1}]));
    snapshot(feed,'8','2','1','0');
    const recovered = batch('8',[{event:'knowledge',seq:'1',target:3,role:'witch'}],{stream:'private',private_stream_id:'4',event:'sync_batch'});
    feed.receiveBatch(recovered);
    feed.receiveBatch({...recovered,event:'event_batch'});
    snapshot(feed,'8','3','1','0',{day:1,night:1},'5');
    feed.receiveBatch({...recovered,event:'event_batch'});
    t.mock.timers.tick(BULLETIN_MS);
    assert.equal(shown.length,2);
    stop();
    playback.clear();
});

test('returning mid-deal consumes earlier opening events silently including the daylight boundary', t => {
    t.mock.timers.enable({apis:['setTimeout']});
    const feed = new RoomFeed('7','2'), shown = [];
    const playback = new JudgePlayback(item => { if (item) shown.push(item); });
    snapshot(feed,null,'1','0');
    const opening = batch('8',[{event:'window_opened',phase:'sheriff_signup',day:1,night:1,seq:'1'}]);
    feed.receiveBatch(opening);
    const stop = feed.observeEvents(playback);
    feed.receiveBatch(batch('8',[{event:'window_opened',phase:'sheriff_speech',speaker:0,day:1,night:1,seq:'2'}]));
    snapshot(feed,'8','2','2','0',{day:1,night:1,phase:'sheriff_speech',speaker:0});
    feed.receiveBatch(opening);
    t.mock.timers.tick(BULLETIN_MS);
    assert.deepEqual(shown.map(x=>x.motion),['speech']);
    stop();
    playback.clear();
});

test('the catalog reports only event evidence and preserves private inspection variants', () => {
    const immune = judgeEvent({event:'public_skill_used',skill:'exile_immunity',actor:0,targets:[]});
    assert.equal(immune.motion,'shield');
    assert.deepEqual(immune.seats,[0]);
    assert.equal(judgeEvent({event:'vote_result',result:'exile_selected',seats:[0]}).text,'选定放逐对象 0 号席');
    assert.equal(judgeEvent({event:'badge_changed',reason:'transferred',previous:0,holder:1}).motion,'transfer');
    assert.equal(judgeEvent({event:'badge_changed',reason:'unclaimed',previous:null,holder:null}).text,'无人当选 警徽弃置');
    const ballots = judgeEvent({event:'ballots',kind:'sheriff',round:1,votes:[
        {seat:0,submission:'cast',target:2}, {seat:1,submission:'cast',target:2},
        {seat:3,submission:'pending',target:null}, {seat:4,submission:'abstained',target:null},
    ]});
    assert.equal(ballots.text,'警长重投 公开票型');
    assert.deepEqual(ballots.seats,[0,2,1,3,4]);
    assert.deepEqual(ballots.votes,[[0,2],[1,2]]);
    assert.deepEqual(judgeEvent({event:'ballots',votes:[{seat:0,submission:'pending',target:4},
        {seat:1,submission:'cast',target:null}]}).votes,[]);
    assert.equal(judgeEvent({event:'crow_votes_added',target:3,extra_votes:1}).votes,undefined);
    assert.equal(judgeEvent({event:'public_skill_used',actor:2,skill:'future_skill'}).motion,'skill');
    assert.equal(judgeEvent({event:'knowledge',target:2,role:'seer'}),undefined);
    assert.equal(privateKnowledge({event:'card_dealt',role:'seer'}),undefined);
    assert.match(privateKnowledge({event:'knowledge',target:0,role:'seer'}).text,/预言家/);
    assert.match(privateKnowledge({event:'knowledge',target:2,faction:2}).text,/狼人阵营/);
    assert.match(privateKnowledge({event:'knowledge',target:1,paired_target:0,contains_wolf:true}).text,/中有狼/);
    const entry = {event:'knowledge',day:0,night:1,kind:'witch_wounds',targets:[0,3]};
    assert.deepEqual(privateKnowledge(entry),{text:'第 1 夜 · 刀口为 0 号、3 号',motion:'knowledge',glyph:'wolf_attack',seats:[0,3]});
    assert.equal(privateKnowledge({...entry,targets:[]}).text,'第 1 夜 · 空刀');
    const receipt = {event:'knowledge',kind:'skill_received',skill:'poison',skill_instance_id:'34',day:0,night:1};
    assert.deepEqual(privateKnowledge(receipt),{text:'第 1 夜 · 你收到了一次性技能：毒药',motion:'knowledge',glyph:'grant_skill',seats:[]});
    const choice = {...entry,kind:'skill_choice',skill:'exchange_targets'};
    assert.equal(privateKnowledge(choice),undefined);
    assert.equal(knowledgeText(choice),'第 1 夜 · 已提交交换座位目标，目标 0 号、3 号');
    assert.match(knowledgeText({...choice,skill:'grant_skill',targets:[0],selected_skill:'poison'}),/目标 0 号，赠予毒药/);
    assert.match(knowledgeText({...choice,skill:'cooperative_poison',targets:[3],helpers:[0]}),/目标 3 号，邀请 0 号/);
    assert.match(knowledgeText({...choice,skill:'patrol',targets:[],direction:'clockwise',day:1}),/第 1 天.*顺时针/);
    assert.match(privateKnowledge({...entry,kind:'cooperative_poison_result',target:0,approved:false}).text,/对 0 号 的协作毒药未获批/);
});

test('private submissions preserve gifts, helpers, zero-valued seats and distinct answers', () => {
    assert.match(submissionText({action:'use_skill',skill:'grant_skill',targets:[0],selected_skill:'poison'}),/目标 0 号，赠予毒药/);
    assert.match(submissionText({action:'use_skill',skill:'cooperative_poison',targets:[3],helpers:[0,2]}),/目标 3 号，邀请 0 号、2 号/);
    assert.equal(submissionText({action:'vote',target:0}),'投票给 0 号');
    assert.equal(submissionText({action:'vote',target:null}),'弃权');
    assert.equal(submissionText({action:'decision',decision_id:'0',choice:'reject'}),'邀请 0 · 拒绝');
});

test('public mirror filters stale phases, former speakers and private cues while preserving public reveals', () => {
    const board={phase:'day_speech',speaker:2,day:1,night:1};
    const cue=(fields,period)=>({...judgeEvent({event:'window_opened',...fields},period),stream:'public',seq:'8'});
    const day=cue(board,'night/1');
    assert.equal(publicCue(day,board),day);
    assert.equal(publicCue(day,null),null);
    assert.equal(publicCue(day,{...board,speaker:5}),null);
    assert.equal(publicCue(day,{...board,day:2,night:2}),null);
    assert.equal(publicCue(cue({phase:'night_actions',day:0,night:1},'start'),board),null);
    const card={...judgeEvent({event:'card_revealed',role:'seer',seat:3}),stream:'public',seq:'9'};
    assert.equal(publicCue(card,board).role,'seer');
    assert.equal(publicCue({...card,stream:'private'},board),null);
    assert.equal(publicCue({...card,stream:'private',motion:'knowledge'},board),null);
});

test('turn results distinguish editable signup, withdrawal, abstention and skill targets',()=>{
    assert.equal(turnResult('sheriff_signup',[],'sheriff_candidacy'),undefined);
    for(const phase of ['sheriff_speech','tie_speech']){
        assert.equal(turnResult(phase,[],'sheriff_candidacy').title,'已退水');
        assert.equal(turnResult(phase,[],'game_chat/game'),undefined);
    }
    assert.equal(turnResult('exile_vote',[{action:'vote',target:0}]).title,'已投给 0 号');
    assert.equal(turnResult('exile_vote',[{action:'vote',target:null}]).title,'已弃权');
    const inspect={action:'use_skill',skill:'inspect_alignment',targets:[0]};
    assert.equal(turnResult('night_actions',[inspect]).title,'已选择查验 0 号');
    assert.equal(turnResult('night_actions',[inspect,{action:'pass'}]).title,'已提交 2 项行动');
    assert.equal(turnResult('night_actions',[],'use_skill/1'),undefined);
});

test('a paired phase change skips only overtaken captions without stalling queued knowledge', t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const feed=new RoomFeed('7','2'), shown=[];
    const playback=new JudgePlayback(item=>{if(item)shown.push(item.motion);});
    const night={day:0,night:1,phase:'night_actions'};
    snapshot(feed,'8','1','0','0',night);
    const stop=feed.observeEvents(playback);
    feed.receiveBatch(batch('8',[{event:'window_opened',...night,seq:'1'}]));
    feed.receiveBatch(batch('8',[{event:'knowledge',seq:'1',target:0,paired_target:2,contains_wolf:false}],
        {stream:'private',private_stream_id:'4'}));
    assert.deepEqual(shown,['window']);
    snapshot(feed,'8','2','1','1',{day:1,night:1,phase:'sheriff_signup'});
    assert.deepEqual(shown,['window','knowledge']);
    stop();
    playback.clear();
});

test('night steps with identical phase and speaker use the event window, including batched openings', t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const feed=new RoomFeed('7','2');
    let current;
    const playback=new JudgePlayback(item=>current=item);
    const night={day:0,night:1,phase:'night_actions',speaker:null};
    const step=id=>({...night,event:'window_opened',seq:id,window_id:id});
    snapshot(feed,null,'1','0');
    const stop=feed.observeEvents(playback);
    feed.receiveBatch(batch('8',[step('1'),step('2')],{window_id:'2'}));
    snapshot(feed,'8','2','2','0',{...night,window_id:'2'});
    assert.equal(current.seq,'2');
    feed.receiveBatch(batch('8',[step('3')]));
    snapshot(feed,'8','3','2','0',{...night,window_id:'2'});
    assert.equal(current.seq,'2');
    snapshot(feed,'8','4','3','0',{...night,window_id:'3'});
    assert.equal(current.seq,'3');
    assert.equal(publicCue(current,{...night,window_id:'2'}),null);
    stop();
    playback.clear();
});

test('settlement skips invisible private and phase banners while retaining public events in order', t=>{
    t.mock.timers.enable({apis:['setTimeout']});
    const feed=new RoomFeed('7','2'), shown=[];
    const playback=new JudgePlayback(item=>{if(item) shown.push(item.motion);});
    snapshot(feed,'8','1','0');
    const stop=feed.observeEvents(playback);
    feed.receiveBatch(batch('8',[{event:'knowledge',seq:'1',target:1,role:'witch'}],
        {stream:'private',private_stream_id:'4'}));
    feed.receiveBatch(batch('8',[
        {event:'window_opened',phase:'last_words',speaker:1,day:1,night:1,seq:'1'},
        {event:'death',seat:2,seq:'2'},
        {event:'game_ended',reason:'victory',winning_factions:[1],seq:'3'},
    ]));
    snapshot(feed,'8','2','3','1',null);
    assert.deepEqual(shown,['knowledge','out']);
    t.mock.timers.tick(BULLETIN_MS);
    assert.deepEqual(shown,['knowledge','out','end']);
    stop();
    playback.clear();
});

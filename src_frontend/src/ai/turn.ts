import { actionKey, allowed, chatText } from '../protocol/actions.ts';
import { compareSeq, identifiesMerchantDonor, object, type Action, type Board, type Fields, type Pair } from '../protocol/messages.ts';
import type { campaignEvidence, HistoryEntry, Recordings } from '../storage/recordings.ts';
import type { Note } from '../storage/notebook.ts';
import { roles, type RoleId, victoryObjective, skills, type SkillId, randomTargetSkills } from '../data/catalog.ts';
import { electionExplosionRule } from '../data/sheriff-badge.ts';

const playActions = new Set(['game_chat','end_speech','use_skill','pass','vote','sheriff_candidacy','decision']);
const handFields = ['seat','role','dealt_role','observed_role','faction','known_wolves','mutual_wolves','idol','copy_source','skills','knowledge',
    'team_attack_target','rescue_targets','wolf_attack_votes','submitted'];
const eventFields = ['extra_votes','event','seq','seat','sender','channel','text','window_id','phase','day','night','speaker','decision_id',
    'role','faction','target','paired_target','contains_wolf','skill','actor','targets','kind','round','votes','result','seats',
    'previous','holder','reason','user_id','skill_instance_id','source','helpers','selected_skill','direction','approved'];
function fields(row: Fields, keys: string[]) { return Object.fromEntries(keys.filter(key => key in row).map(key => [key,row[key]])); }
function anonymousGift(row: Fields): Fields {
    return identifiesMerchantDonor(row) ? {...row,source:{origin:'granted'}} : row;
}
export function turnScope(pair: Pair) {
    return JSON.stringify([pair.self.user_id,pair.room.room_id,pair.room.game_id,pair.self.private_stream_id,pair.room.window_id]);
}
export function actionsFor(pair: Pair): Action[] {
    if (!pair.room.running || !pair.self.current_game) return [];
    return pair.self.actions.filter(a => playActions.has(a.action) && (a.action !== 'game_chat' || pair.self.chat[a.channel ?? ''] === 'write'));
}
export function toolName(a: Action): string {
    switch (a.action) {
        case 'game_chat':
            if (a.channel === 'game') return 'speak';
            if (a.channel === 'faction') return 'faction_chat';
            return 'collaboration_chat_' + a.decision_id;
        case 'end_speech': return 'end_speak';
        case 'use_skill': return 'use_skill_' + a.skill_instance_id;
        case 'decision': return 'reply_' + a.decision_id;
        default: return a.action;
    }
}

export function moveArgs(pair: Pair, action: Action, input: Fields): Fields | null {
    let args: Fields;
    switch (action.action) {
        case 'vote': args = {target:input.target}; break;
        case 'use_skill':
            args = {targets:input.targets ?? []};
            if (action.selected_skills) args.selected_skill = input.selected_skill;
            if (action.helper_count) args.helpers = input.helpers;
            break;
        case 'sheriff_candidacy': args = {standing:input.standing}; break;
        case 'decision': args = {choice:input.choice, targets:input.targets ?? []}; break;
        case 'game_chat':
            if (!chatText(input.text)) return null;
            args = {text:input.text}; break;
        case 'end_speech': case 'pass': args = {}; break;
        default: return null;
    }
    return allowed(pair, action, args) ? args : null;
}

/** Choose one remaining server action when this seat must finish without another inference. */
export function automaticMove(pair: Pair, menu: Action[]) {
    const phase = pair.room.current_game!.phase;
    for (const action of menu) {
        let input: Fields;
        let label: string;
        switch (action.action) {
            case 'end_speech': input = {}; label = '直接交棒'; break;
            case 'pass': input = {}; label = '放弃剩余技能'; break;
            case 'vote': input = {target:null}; label = '弃权'; break;
            case 'sheriff_candidacy':
                if (phase !== 'sheriff_signup') continue;
                input = {standing:false}; label = '不竞选'; break;
            case 'decision':
                input = {choice:phase === 'speech_order' ? 'clockwise' : 'reject',targets:[]};
                label = phase === 'speech_order' ? '选择顺时针' : '拒绝决策 '+action.decision_id; break;
            case 'use_skill': {
                if (phase !== 'night_actions' || !action.skill || !randomTargetSkills.has(action.skill)) continue;
                const candidates = action.candidates?.filter(seat => seat !== null);
                if (!candidates?.length) continue;
                const target = candidates[Math.floor(Math.random()*candidates.length)];
                input = {targets:[target]}; label = skills[action.skill as SkillId].name+'选择 '+target+' 号'; break;
            }
            default: continue;
        }
        const args = moveArgs(pair,action,input);
        if (args) return {action,args,label};
    }
}

type Memory = {source: HistoryEntry['stream']; event: Fields};
export function visibleHistory(rows: HistoryEntry[], search = '', participants: Board['participants'] = []): Memory[] {
    const seat = /^(\d+)\s*号(?:席)?$/.exec(search);
    const window = /^窗口\s*(\d+)$/.exec(search);
    const reference=/^(public|private)#(\d+)$/.exec(search);
    let publicSeq: string | undefined;
    let observedWindow: unknown = null;
    return rows.map(({stream,event}) => {
        const visible = anonymousGift(fields(event,eventFields));
        if (['member_joined','member_left','member_kicked','host_changed'].includes(event.event)) {
            const player = participants.find(p => p.user_id === event.user_id);
            if (player) visible.seat = player.seat;
        }
        if (stream === 'public') {
            if (publicSeq === undefined || BigInt.asUintN(64,BigInt(publicSeq)+1n) !== BigInt(event.seq)) observedWindow = null;
            if (event.event === 'window_opened') observedWindow = event.window_id;
            if (event.event === 'death' || event.event === 'card_revealed') visible.observed_window = observedWindow;
            publicSeq = event.seq;
        }
        return {source:stream,event:visible};
    }).filter(({event,source}) => {
        if (reference) return source===reference[1] && event.seq===reference[2];
        if (seat) {
            const n=Number(seat[1]);
            return [event.seat,event.actor,event.speaker,event.target,event.paired_target,event.holder,event.previous].includes(n)
                || [event.targets,event.seats,event.helpers].some(group=>Array.isArray(group) && group.includes(n))
                || Array.isArray(event.votes) && event.votes.some(v=>object(v) && (v.seat===n || v.target===n));
        }
        if (window) return event.window_id === window[1] || event.observed_window === window[1];
        if (event.kind === 'skill_received' && (search === '受赠' || skills[event.skill as SkillId]?.name.includes(search))) return true;
        return !search || [event.text,event.event,event.channel,event.skill,event.selected_skill,event.kind].some(value=>typeof value==='string' && value.includes(search));
    });
}

const PAGE_SIZE = 24;
const RECENT_EVENTS = 16;
const EARLIER_EVENTS = 32;
const EARLIER_CHAT_CODEPOINTS = 32;
export type RecallCursor = {public?:string | null; private?:string | null; version?:string | null};
type RecalledSnapshot = ReturnType<typeof campaignEvidence>[number] | Awaited<ReturnType<Recordings['windowEvidence']>>[number];

export function recallPage(rows: HistoryEntry[], query: string, before?: RecallCursor, snapshots?: RecalledSnapshot[],
    participants: Board['participants'] = []) {
    const hits = query === '警选' ? [] : visibleHistory(rows,query,participants);
    const streamHits = (stream: HistoryEntry['stream']) => {
        const limit = before?.[stream];
        return hits.filter(row => row.source === stream && limit !== null &&
            (limit === undefined || compareSeq(String(row.event.seq),limit)<0));
    };
    const pub = streamHits('public'), priv = streamHits('private');
    const version = before?.version;
    const frames = snapshots?.filter(frame => version !== null && (version === undefined || BigInt(frame.version)<BigInt(version))) ?? [];
    // Share one page fairly; event sequences on different streams and snapshot versions are independent.
    const groups = [pub,priv,frames];
    const counts = [0,0,0];
    let remaining = Math.min(PAGE_SIZE,pub.length+priv.length+frames.length);
    while (remaining > 0) {
        for (let i=0; i<groups.length && remaining>0; i++) {
            if (counts[i] < groups[i].length) { counts[i]++; remaining--; }
        }
    }
    const [publicCount,privateCount,frameCount] = counts;
    const entries = [...pub.slice(pub.length-publicCount),...priv.slice(priv.length-privateCount)];
    const pageFrames = frames.slice(frames.length-frameCount);
    const next = groups.some((group,i)=>counts[i]<group.length) ? {
        public: pub.length > publicCount ? String(pub[pub.length-publicCount].event.seq) : null,
        private: priv.length > privateCount ? String(priv[priv.length-privateCount].event.seq) : null,
        version: frames.length > frameCount ? pageFrames[0].version : null,
    } : undefined;
    return {entries, snapshots:snapshots ? pageFrames : undefined, next};
}

export type Waters = {public?: string; private?: string};
export function evidenceWaters(rows: HistoryEntry[]): Waters {
    const water: Waters = {};
    for (const {stream,event} of rows) water[stream] = event.seq;
    return water;
}
export function historyAtDecision(pair: Pair, delivered: HistoryEntry[], archived: HistoryEntry[]) {
    if (delivered === archived) return delivered;
    const water=evidenceWaters(delivered);
    const limit=(stream: 'public'|'private')=>{
        const paired=stream==='public'?pair.room.public_seq:pair.self.private_seq;
        const live=water[stream];
        return live && compareSeq(live,paired)>0 ? live : paired;
    };
    // Chat batches can advance independently of the paired board; cap archive reads at the observed cut.
    // A storage gap can leave live events missing from the archive. Prefer the delivered copy on overlap.
    const streams = {public:new Map<string,HistoryEntry>(), private:new Map<string,HistoryEntry>()};
    for (const row of archived) {
        if (compareSeq(row.event.seq,limit(row.stream))<=0) streams[row.stream].set(row.event.seq,row);
    }
    for (const row of delivered) streams[row.stream].set(row.event.seq,row);
    return Object.values(streams).flatMap(rows=>[...rows.values()].sort((a,b)=>compareSeq(a.event.seq,b.event.seq)));
}
export function relevantChat(pair: Pair, event: Fields) {
    if (event.event !== 'chat' || event.sender === pair.self.user_id) return false;
    if (event.channel === 'collaboration') return pair.self.actions.some(a=>a.channel === event.channel && a.decision_id === event.decision_id);
    return event.window_id === pair.room.window_id;
}
function publicTable(board: Board) {
    return {speaker:board.speaker,speech:board.speech,sheriff:board.sheriff,badgeDiscarded:board.badge_discarded,
        candidates:board.candidates,vote:board.vote,bearRoared:board.bear_roared};
}
// A missed duel resumes the same round with a new order starting at the interrupted seat.
function beforeSpeechResumed(board: Board, events: Fields[], firstWindow: string) {
    const turns: {id: string; seat: number}[] = [];
    const start = events.findIndex(e => e.event === 'window_opened' && e.window_id === firstWindow);
    for (let i = start - 1; i >= 0; i--) {
        const event = events[i];
        if (BigInt.asUintN(64,BigInt(String(event.seq))+1n) !== BigInt(String(events[i+1].seq))) break;
        if (event.event === 'vote_result' && event.result === 'pk') return {turns:turns.reverse(), knownStart:true};
        if (event.event !== 'window_opened') continue;
        if (event.phase === board.phase && event.day === board.day && event.night === board.night && typeof event.speaker === 'number') {
            turns.push({id:String(event.window_id),seat:event.speaker});
        } else if (event.day !== board.day || event.night !== board.night ||
            !['last_words','death_skill','badge_transfer'].includes(String(event.phase))) {
            return {turns:turns.reverse(), knownStart:true};
        }
    }
    return {turns:turns.reverse(), knownStart:false};
}
function speechProgress(board: Board, speech: NonNullable<Board['speech']>, history: Memory[], historyGap: boolean) {
    if (board.phase === 'last_words') return '轮到你留遗言。';
    const events = history.filter(row => row.source === 'public').map(row => row.event);
    const firstWindow = BigInt(board.window_id) - BigInt(speech.index);
    const canResume = board.phase === 'day_speech' || (board.phase === 'tie_speech' && board.vote?.kind === 'exile');
    const before = canResume ? beforeSpeechResumed(board,events,String(firstWindow)) : {turns:[], knownStart:true};
    const prefixUnknown = !before.knownStart && board.configuration.deck.knight > 0;
    const current = speech.order.slice(0,speech.index+1).map((seat,i) => ({
        id:String(firstWindow + BigInt(i)), seat,
    }));
    const windows = [...before.turns,...current].map(({id,seat}) => ({
        id, seat, spoke:false, complete:false,
    }));
    const byId = new Map(windows.map(window => [window.id,window]));
    let open: typeof windows[number] | undefined;
    let lastSeq: bigint | undefined;
    for (const event of events) {
        const seq = BigInt(String(event.seq));
        if (lastSeq === undefined || BigInt.asUintN(64,lastSeq+1n) !== seq) open = undefined;
        lastSeq = seq;
        if (event.event === 'window_opened') {
            const window = byId.get(String(event.window_id));
            const matches = window && event.speaker === window.seat && event.phase === board.phase &&
                event.day === board.day && event.night === board.night;
            if (open) open.complete = true;
            open = matches ? window : undefined;
        } else if (event.event === 'chat' && event.channel === 'game') {
            const window = byId.get(String(event.window_id));
            if (window && window.seat === event.seat) window.spoke = true;
        }
    }
    // With a truncated prefix the first visible speaker may already have spoken before the duel.
    if (prefixUnknown) windows[0].complete = false;
    const order = [...new Set([...before.turns.map(w => w.seat), ...speech.order])];
    const index = order.indexOf(speech.current);
    const prior = order.slice(0,index).map(seat => {
        const parts = windows.filter(w => w.seat === seat);
        return {seat, spoke:parts.some(w => w.spoke), complete:parts.every(w => w.complete)};
    });
    const skipped = prior.filter(w => w.complete && !w.spoke).map(w => w.seat);
    const seats = (group: number[]) => group.map(seat => seat + ' 号').join('、');
    const gapNote = historyGap || prefixUnknown || prior.some(w => !w.complete) ? '（记录不全）' : '';
    const past = skipped.length ? `已空过：${seats(skipped)}${gapNote}。` :
        prefixUnknown || prior.some(w => !w.complete && !w.spoke) ? '空过情况记录不全。' : `无人空过${gapNote}。`;
    const remaining = order.slice(index+1);
    const scope = prefixUnknown ? '当前可见发言顺序' : '本轮发言顺序';
    const sequence = order.map(seat => seat + ' 号').join(' → ');
    let task = `${scope}为 ${sequence}。你是第 ${index + 1} 位，共 ${order.length} 位。` + past;
    task += remaining.length ? `后续可发言：${seats(remaining)}。` : '后续无人发言。';
    if (speech.next === null && board.sheriff === speech.current)
        task += '你是最后一位发言的警长。请在发言中归票，说出建议投给哪一席以及理由。';
    return task;
}
function deckGuide(deck: Board['configuration']['deck']) {
    const inPlay = (Object.keys(roles) as RoleId[]).filter(role => deck[role] > 0);
    const roleRules = inPlay.map(role => ({
        role, name:roles[role].name, summary:roles[role].summary, nativeSkills:roles[role].nativeSkills,
    }));
    const skillIds = new Set(roleRules.flatMap(entry => [...entry.nativeSkills]));
    return {roles:roleRules, skills:Object.fromEntries(Array.from(skillIds, id => [id, skills[id]]))};
}
function wolfTactics({deck, rules}: Board['configuration']) {
    const claims = [];
    if (deck.seer > 0) claims.push('冒充普通预言家，编报对一席的查验，说明给谁发金水或查杀');
    if (deck.awakened_seer > 0) claims.push('冒充觉醒预言家，编报同验的两席及这组是否含狼');
    const publicAlly = claims.length ? '你判断的真预言家或其他好人' : '你判断的好人';
    const tactics = [
        '冲锋时，在公开发言中为狼队友站边，投票配合他的主张，用桌上的发言或票型解释理由。',
        '潜水时，少带节奏，轮到自己发言就简短交代判断和投票倾向。',
        `倒钩时，公开支持${publicAlly}。必要时质疑狼队友或投他出局，争取好人信任。`,
    ];
    if (claims.length) {
        let claim = '悍跳时可以' + claims.join('，也可以') + '。后续发言要和先前报过的查验一致。';
        if (rules.sheriff) claim += '上警争警徽时可以报警徽流，说清下一夜准备验谁，以及不同查验结果下分别把警徽交给谁。';
        tactics.push(claim);
    }
    return tactics;
}
export function decisionBasis(pair: Pair, rows: HistoryEntry[]) {
    const board=pair.room.current_game!;
    const evidence = rows.filter(({event}) => {
        if (event.event === 'member_joined' || event.event === 'host_changed') return false;
        if (event.event === 'member_left' || event.event === 'member_kicked')
            return board.participants.some(p => p.user_id === event.user_id);
        if (event.event === 'chat') return event.channel === 'game' || event.channel === 'faction' || relevantChat(pair,event);
        return true;
    });
    return JSON.stringify([actionsFor(pair),pair.self.chat,fields(pair.self.current_game!,handFields),publicTable(board),board.participants,
        board.day,board.night,board.phase,board.night_step,board.configuration,evidenceWaters(evidence)]);
}

const tasks: Record<string,string> = {
    vote:'target 从 candidates 选一席，允许 null 时可用 null 弃权',
    game_chat:'text 会原样送给频道里的玩家。建议用自己的话先说判断或提议，再从本局选一条关键依据，讲清它为什么支持你的看法。线索不足时，可以直接追问影响判断的疑点。省去寒暄和逐席复盘。',
    end_speech:'直接交棒。',
    append_note:'追加一条仅自己可见的笔记。已有 16 条时，先删除再追加。',
    update_note:'用新正文替换指定笔记，成功后返回新编号，原编号失效。',
    delete_note:'删除本人指定编号的笔记，释放一个空位。',
    pass:'放弃本窗剩余技能', use_skill:'按实例的候选、数量和协助者选座',
    decision:'用 choice 答复本项邀请或裁定，按需选 targets',
    sheriff_candidacy:'报名时只表态一次，standing 填 true 上警或 false 不上警。警上发言及警选 PK 期间可填 false 退水，退水后仍无警选票。',
    wait:'本批完成后等待新消息或新的行动机会。临近截止时优先完成待办。',
    recall:'多项查询请在同一回复中分别调用 recall。query 可填 3号、窗口2、关键词、public#12、private#12 或「警选」。有更早记录时可填「更早」。窗口可查熊咆哮与狼队刀票。警选记录仅说明本席看到的候选名单变化。',
};
function speechTask(actions: Action[], speaker: Board['speaker'], seat: number) {
    if (speaker == null) return '';
    if (speaker !== seat) return actions.some(a => a.action === 'wait')
        ? `现在是 ${speaker} 号发言。旁听时默认调用 wait 继续听，出现值得立即行动的新证据再作决定。` : '';
    if (!actions.some(a => a.action === 'end_speech')) return '';
    if (actions.some(a => a.action === 'game_chat' && a.channel === 'game'))
        return '轮到你发言。正常发言并交棒时，在同一回复中调用 speak 和 end_speak。确已决定的退水或技能也可同批提交，交棒在其他游戏行动之后执行，笔记最后保存。';
    return '本席现在可以交棒。发言已结束、也没有新的行动理由时，直接调用 end_speak。';
}

function recallValue(step:unknown) {
    if (object(step) && step.tool === 'recall' && step.state === 'success' && object(step.value)) return step.value;
}

// Rehosting restores the receipt and the current page from separate JSON records.
function samePayload(a:unknown, b:unknown) {
    return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function promptFeedback(feedback:unknown):unknown {
    if (!object(feedback)) return feedback;
    const {steps,modelBeforeAutomatic:prior,previousBatch} = feedback;
    // An automatic turn with no work inherits the model steps. Keep the error and window
    // but send the identical batch only once, including after a retry in another window.
    const repeated = object(prior) && prior.window === feedback.window && Array.isArray(steps) &&
        Array.isArray(prior.steps) && steps.some(recallValue) && samePayload(steps,prior.steps);
    return {...feedback,modelBeforeAutomatic:repeated ? {...prior,steps:undefined} : prior,
        previousBatch:promptFeedback(previousBatch)};
}

function feedbackHasPage(feedback:unknown, query:string, page:ReturnType<typeof recallPage>) {
    if (!object(feedback)) return false;
    const matches = (step:unknown) => {
        const value = recallValue(step);
        return value === page || value?.query === query &&
            samePayload(value.entries,page.entries) && samePayload(value.snapshots,page.snapshots);
    };
    return [feedback,feedback.modelBeforeAutomatic].some(batch =>
        object(batch) && Array.isArray(batch.steps) && batch.steps.some(matches));
}

export function observation(pair: Pair, actions: Action[], rows: HistoryEntry[], gap: boolean, remaining: number,
    recall: string, feedback: unknown, previous: Waters = {}, notes: Note[] = [],
    recalledSnapshots?: Awaited<ReturnType<Recordings['windowEvidence']>>,
    page = recall ? recallPage(rows,recall,undefined,recalledSnapshots,pair.room.current_game!.participants) : undefined, noteStatus = '就绪',
    batchesRemaining?: Record<string,number | null>) {
    const board = pair.room.current_game!;
    const hand = pair.self.current_game!;
    const receipts = promptFeedback(feedback);
    const inFeedback = page && feedbackHasPage(receipts,recall,page);
    const isWolf = hand.faction === 2;
    const mayWithdraw = (board.phase === 'sheriff_speech' || (board.phase === 'tie_speech' && board.vote?.kind === 'sheriff')) &&
        actions.some(a => a.action === 'sheriff_candidacy' && a.standing?.includes(false));
    const role = hand.role as RoleId;
    const all = visibleHistory(rows,'',board.participants);
    const history = ['public','private'].map(source => {
        const stream = all.filter(row => row.source === source).map(row => row.event);
        const older = stream.slice(0,-RECENT_EVENTS);
        // Retain source sequence numbers for looking up a compressed statement verbatim.
        const water = previous[source as keyof Waters];
        const last = stream.at(-1)?.seq;
        const delta = water === undefined ? stream : stream.filter(e=>compareSeq(String(e.seq),water)>0);
        return {source, water:last, since:water, newCount:delta.length, earlierCount:older.length, earlier:older.slice(-EARLIER_EVENTS).map(event =>
            event.event === 'chat' ? {...event,text:Array.from(String(event.text)).slice(0,EARLIER_CHAT_CODEPOINTS).join('')} : event),
            recent:stream.slice(-RECENT_EVENTS)};
    });
    const objective = victoryObjective(role, hand.faction, hand.idol != null && hand.dealt_role !== 'awakened_lonely_maiden', board.configuration.rules.victory);
    const roster = board.participants.map(p => ({seat:p.seat, user_id:p.user_id, name:p.display_name, alive:p.alive, revealed:p.role}));
    const ownSkills = Array.isArray(hand.skills) ? hand.skills.filter(object).map(instance => {
        const skill = skills[instance.skill as SkillId];
        return {
            ...fields(anonymousGift(instance),['skill_instance_id','skill','source','remaining','used_targets','previous_targets','last_used_night','enhanced']),
            name:skill?.name, trigger:skill?.trigger, rule:skill?.effect,
        };
    }) : [];
    return JSON.stringify({
        task:speechTask(actions,board.speaker,hand.seat) +
            '根据本席掌握的信息，完成当前行动。如有邀请，按 decision_id 分别答复。',
        evidenceGuide:'deckGuide 是本局公开牌组的角色和原生技能说明，具体座位身份要从本席可见的证据判断。public 与 private 的 seq 编号仅用于本人回查。chat 是具名玩家主张。私有知识中，skill_received 表示你已收到匿名赠予的一次性技能，可用「受赠」、技能名或窗口回查。skill_choice 记录你提交的技能和原选座号，实际效果可能受换位、反射或保护影响。witch_wounds 是当时获知的刀口，空数组表示空刀。cooperative_poison_result 是协作是否获批。查验记录中的座号是原先选的目标。',
        objective, roleRule:roles[role]?.summary, referencePlay:roles[role]?.play, configuration: board.configuration,
        wolfTactics:isWolf ? wolfTactics(board.configuration) : undefined,
        deckGuide:deckGuide(board.configuration.deck), roster,
        electionRule: board.configuration.rules.sheriff ? electionExplosionRule(board.configuration.rules.sheriff_badge_explosion) : '本局未启用警长，没有警徽可吞。',
        clock:{day:board.day,night:board.night,phase:board.phase,step:board.night_step,window:board.window_id,remainingMs:Math.max(0,Math.round(remaining))},
        public:publicTable(board),
        private:{...fields(hand,handFields),skills:ownSkills,knowledge:hand.knowledge?.map(anonymousGift),submitted:hand.submitted?.map(anonymousGift)},
        chat:pair.self.chat, history, historyGap:gap, notes, noteStatus, batchesRemaining,
        observedWindowGuide:'死亡与翻牌的 observed_window 是公开播报前最近一次连续可见的开窗；null 表示归属未知。警选的 added、removed 是本席观察到的名单差异，离开名单的原因可能未知。',
        recalled:inFeedback ? undefined : page?.entries,
        recalledSnapshots:inFeedback && page?.snapshots ? undefined : page?.snapshots ?? recalledSnapshots,
        recallPage:page ? {query:recall,hasEarlier:!!page.next,nextBefore:page.next} : undefined, feedback:receipts || undefined,
        options:actions.map(a => {
            let task = tasks[a.action];
            if (mayWithdraw && a.action === 'sheriff_candidacy')
                task = 'standing 只能填 false，提交后正式退水。本次警选中，曾上警的候选人始终没有选票。公开表示支持谁只是一条发言。';
            if (mayWithdraw && a.action === 'end_speech')
                task = '结束本轮发言并保留候选资格。若决定退水，请选择 sheriff_candidacy。';
            if ((a.action === 'game_chat' && a.channel === 'game') && board.speech?.current === hand.seat) {
                task += speechProgress(board,board.speech,all,gap);
            }
            if (isWolf && a.channel === 'faction')
                task += '和互认队友夜聊时可以只谈刀口，也可以商量白天谁负责哪种战术。收到提议后可以认领分工或提出调整。';
            if (isWolf && a.channel === 'game')
                task += '全桌都听得到。考虑伪装和争取信任。若夜里已有分工，就按你对外声称的身份发言。' +
                    '即使你已自爆、翻牌或出局，遗言仍要帮狼队取胜。可以承认自己已公开的身份，队友身份、未公开的刀口、夜聊和分工仍须保密。' +
                    '可以用公开发言和票型为某席辩护、质疑或反踩，也可以诈唬。可以引用或质疑别人公开说过的话，别用狼队私下的信息替它作证。';
            if (isWolf && a.action === 'use_skill') {
                if (a.skill === 'wolf_attack') task += '。结合队友实际发言和已投目标选择刀口。';
                if (a.skill === 'self_destruct')
                    task = '默认保留普通自爆。首日还没人公开发言、也没有具体威胁时，旁听就选 wait，轮到自己就正常发言并交棒。' +
                        '刚写的笔记、自己的猜想和工具再次出现都不算新证据。若刚决定保留自爆且没有新证据，维持原决定。' +
                        '只有发言、票型等具体证据能说明现在打断能为狼队换来什么，才考虑自爆。例如你的身份已暴露，立即打断能阻止后位好人归票放逐狼队友。' +
                        '刚上警、有人跳预言家、受到一般质疑或房规允许单爆吞徽，单凭这些都应继续正常行动。';
                if (a.skill === 'self_destruct_attack')
                    task = '若发言、票型或本席掌握的信息指向值得带走的关键目标，可以在身份仍隐藏时主动自爆带人。在两种自爆中选择本项，用 targets 指定该席。';
            }
            return {tool:toolName(a),...anonymousGift(a),task,key:actionKey(a)};
        }),
    });
}

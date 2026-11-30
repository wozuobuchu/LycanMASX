import { actionKey, allowed, chatText } from '../protocol/actions.ts';
import { compareSeq, object, type Action, type Board, type Fields, type Pair } from '../protocol/messages.ts';
import type { campaignEvidence, HistoryEntry, PriorChoice, Recordings } from '../storage/recordings.ts';
import type { Move } from './providers.ts';
import type { RoleId } from '../data/roles.ts';
import { roleGuide, victoryObjective } from '../data/role-abilities.ts';
import { skills, type SkillId } from '../data/skills.ts';
import { electionExplosionRule } from '../data/sheriff-badge.ts';

const playActions = new Set(['game_chat','end_speech','use_skill','pass','vote','sheriff_candidacy','decision']);
const handFields = ['seat','role','dealt_role','observed_role','faction','known_wolves','mutual_wolves','idol','copy_source','skills','knowledge',
    'team_attack_target','rescue_targets','wolf_attack_votes','submitted'];
const eventFields = ['extra_votes','event','seq','seat','sender','channel','text','window_id','phase','day','night','speaker','decision_id',
    'role','faction','target','paired_target','contains_wolf','skill','actor','targets','kind','round','votes','result','seats',
    'previous','holder','reason','user_id','skill_instance_id','source','helpers','selected_skill','direction','approved'];
function fields(row: Fields, keys: string[]) { return Object.fromEntries(keys.filter(key => key in row).map(key => [key,row[key]])); }
export function turnScope(pair: Pair) {
    return JSON.stringify([pair.self.user_id,pair.room.room_id,pair.room.game_id,pair.self.private_stream_id,pair.room.window_id]);
}
export function actionsFor(pair: Pair): Action[] {
    if (!pair.room.running || !pair.self.current_game) return [];
    return pair.self.actions.filter(a => playActions.has(a.action) && (a.action !== 'game_chat' || pair.self.chat[a.channel ?? ''] === 'write'));
}
export function moveArgs(pair: Pair, action: Action, move: Move): Fields | null {
    let args: Fields;
    switch (action.action) {
        case 'vote':
            if (move.targets.length > 1) return null;
            args = {target: move.targets[0] ?? null}; break;
        case 'use_skill':
            args = {targets: move.targets};
            if (action.selected_skills) args.selected_skill = move.choice;
            if (action.helper_count) args.helpers = move.helpers;
            break;
        case 'sheriff_candidacy':
            if (!['true','false'].includes(move.choice)) return null;
            args = {standing: move.choice === 'true'}; break;
        case 'decision': args = {choice: move.choice, targets: move.targets}; break;
        case 'game_chat':
            if (!chatText(move.text)) return null;
            args = {text: move.text}; break;
        case 'end_speech': case 'pass': args = {}; break;
        default: return null;
    }
    return allowed(pair, action, args) ? args : null;
}

type Memory = {source: HistoryEntry['stream']; event: Fields};
export function visibleHistory(rows: HistoryEntry[], search = '', participants: Board['participants'] = []): Memory[] {
    const seat = /^(\d+)\s*号(?:席)?$/.exec(search);
    const window = /^窗口\s*(\d+)$/.exec(search);
    const reference=/^(public|private)#(\d+)$/.exec(search);
    let publicSeq: string | undefined;
    let observedWindow: unknown = null;
    return rows.map(({stream,event}) => {
        const visible = fields(event,eventFields);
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
    vote:'从 candidates 选一席放入 targets，允许 null 时可用空数组弃权',
    game_chat:'text 会原样送给频道里的玩家。用玩家听得懂的座号和当时说的话表达观点，把行动私记留给自己。',
    end_speech:'交回发言权', pass:'放弃本窗剩余技能', use_skill:'按实例的候选、数量和协助者选座',
    decision:'用 choice 答复本项邀请或裁定，按需选 targets',
    sheriff_candidacy:'choice 填 "true" 上警或 "false" 不上警／退水，曾上警者退水后仍无警选票',
    wait:'本次保持沉默或保留机会', recall:'text 可填 3号、窗口2、关键词、public#12、private#12 或「警选」。有更早记录时填「更早」翻页，也可换查询。窗口可查熊咆哮与狼队刀票。警选记录仅说明本席看到的候选名单变化。',
};
export function observation(pair: Pair, actions: Action[], rows: HistoryEntry[], gap: boolean, remaining: number,
    recall: string, feedback: string, previous: Waters = {}, discussion = false, priorChoices: PriorChoice[] = [],
    recalledSnapshots?: Awaited<ReturnType<Recordings['windowEvidence']>>,
    page = recall ? recallPage(rows,recall,undefined,recalledSnapshots,pair.room.current_game!.participants) : undefined) {
    const board = pair.room.current_game!;
    const hand = pair.self.current_game!;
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
            ...fields(instance,['skill_instance_id','skill','source','remaining','used_targets','previous_targets','last_used_night','enhanced']),
            name:skill?.name, trigger:skill?.trigger, rule:skill?.effect,
        };
    }) : [];
    return JSON.stringify({
        task:discussion ? '现在有时间先和互认狼队友交流。首先发言时提出一个候选刀口和依据；收到队友提议时回应具体内容，可以提出不同目标。wait 表示跳过讨论，之后独立投刀。' :
            '根据自己收到的报告和各席说过的原话寻找矛盾，判断是否修正上次立场。狼刀结合队友实际发言和已投目标选择；邀请按 decision_id 分别答复。上警后可以争取警徽、回应质疑，听到新证据也可正式退水。',
        evidenceGuide:'public 与 private 的 seq 编号仅用于本人回查。chat 是具名玩家主张。私有知识中，skill_choice 记录你提交的技能和原选座号，实际效果可能受换位、反射或保护影响。witch_wounds 是当时获知的刀口，空数组表示空刀。cooperative_poison_result 是协作是否获批。查验记录中的座号是原先选的目标。可以报查验、引用原话、修正判断。发言时用大家在桌上听到的阶段和座号定位。例如，若记录确实如此，可以说「警上 5 号先说 4 号是好人，后来又说要压 4 号。我想听 5 号解释为什么改口。」示例不是本局证据。',
        objective, roleRule:roleGuide[role]?.summary, referencePlay:roleGuide[role]?.play, configuration: board.configuration, roster,
        electionRule: board.configuration.rules.sheriff ? electionExplosionRule(board.configuration.rules.sheriff_badge_explosion) : '本局未启用警长，没有警徽可吞。',
        discussionTargets:discussion ? actionsFor(pair).find(a=>a.skill==='wolf_attack')?.candidates : undefined,
        clock:{day:board.day,night:board.night,phase:board.phase,step:board.night_step,window:board.window_id,remainingMs:Math.max(0,Math.round(remaining))},
        public:publicTable(board),
        private:{...fields(hand,handFields),skills:ownSkills}, chat:pair.self.chat, history, historyGap:gap, priorChoices,
        observedWindowGuide:'死亡与翻牌的 observed_window 是公开播报前最近一次连续可见的开窗；null 表示归属未知。警选的 added、removed 是本席观察到的名单差异，离开名单的原因可能未知。',
        recalled:page?.entries, recalledSnapshots:page?.snapshots ?? recalledSnapshots,
        recallPage:page ? {query:recall,hasEarlier:!!page.next,nextBefore:page.next} : undefined, feedback:feedback || undefined,
        options:actions.map((a,option) => {
            let task = tasks[a.action];
            if (mayWithdraw && a.action === 'sheriff_candidacy')
                task = 'choice 只能填 "false"，提交后正式退水。本次警选中，曾上警的候选人始终没有选票。公开表示支持谁只是一条发言。';
            if (mayWithdraw && a.action === 'end_speech')
                task = '结束本轮发言并保留候选资格。若决定退水，请选择 sheriff_candidacy。';
            if (a.action === 'game_chat' && a.channel === 'game' && board.speech?.current === hand.seat) {
                const { order, index, next } = board.speech;
                const seats = order.map(seat => seat + ' 号').join(' → ');
                task += `本轮发言顺序为 ${seats}。你是第 ${index + 1} 位，共 ${order.length} 位。`;
                if (next === null && board.sheriff === hand.seat)
                    task += '你是最后一位发言的警长。请在发言中归票，说出建议投给哪一席以及理由。';
            }
            if (a.channel === 'game' && hand.faction === 2)
                task += '全桌都听得到。考虑伪装和争取信任，用公开线索为立场找依据；只有你有意暴露狼身份时才披露夜聊、队友或未公布的刀口。';
            return {option,...a,task,key:actionKey(a)};
        }),
    });
}

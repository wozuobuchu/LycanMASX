import type { Glyph } from '../data/game-art';
import { roles, type RoleId } from '../data/catalog.ts';
import { isId, object, type Fields } from '../protocol/messages.ts';
import { actions, choices, factions, outcomeNames, phaseNames, roleName, seatList, seatName, skillName, sourceName } from './game-labels.ts';

export type Motion = 'window' | 'night' | 'sunrise' | 'speech' | 'out' | 'reveal' | 'skill' |
    'duel' | 'shot' | 'burst' | 'shield' | 'revote' | 'sweep' | 'return' | 'delay' |
    'ballots' | 'verdict' | 'badge' | 'transfer' | 'discard' | 'end' | 'knowledge';
export type Bulletin = {
    text: string; motion: Motion; glyph: Glyph; seats: number[];
    period?: Period; phase?: string; windowId?: string;
    role?: RoleId; votes?: [number,number][];
};
export type Period = 'start' | `night/${number}` | `day/${number}`;

export function periodOf(value: Fields): Period | undefined {
    const {day, night} = value;
    if (typeof day !== 'number' || typeof night !== 'number' || !Number.isSafeInteger(day) || !Number.isSafeInteger(night)
        || day < 0 || night < 1) return undefined;
    if (night === day + 1) return `night/${night}`;
    if (night === day) return `day/${day}`;
}

function seats(...values: unknown[]): number[] {
    return [...new Set(values.filter((v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0))];
}
const seat = (n: unknown) => seatName(n) + '席';
const listed = (values: number[]) => values.length > 2 ? '席位 ' + values.join(' ') : values.map(seat).join(' ');
function cue(text: string, motion: Motion, glyph: Glyph, affected: number[] = []): Bulletin {
    return {text, motion, glyph, seats: affected};
}

const phaseGlyphs: Record<string, Glyph> = {
    sheriff_signup:'signup', sheriff_vote:'vote', exile_vote:'vote', tie_vote:'vote', badge_transfer:'signup',
    night_actions:'night', night_resolution:'night', dawn:'day', dealing:'deck', death_skill:'out', speech_order:'speaking',
};
const skillEffects: Record<string, [Motion, Glyph]> = {
    duel:['duel','duel'], shoot:['shot','shoot'], awakened_shoot:['shot','awakened_shoot'],
    self_destruct:['burst','self_destruct'], self_destruct_attack:['burst','self_destruct_attack'],
    exile_immunity:['shield','protect'], awakened_exile_immunity:['shield','protect'], delay_elimination:['delay','clock'],
    restart_vote:['revote','restart_vote'], patrol:['sweep','patrol'], retaliate_against_voters:['return','retaliate_against_voters'],
};
const verdicts: Record<string,string> = {
    elected:'当选警长', exile_selected:'选定放逐对象', pk:'进入 PK', no_sheriff:'无警长', no_exile:'无人放逐',
};
const badgeLoss: Record<string,string> = {
    discarded:'弃置警徽', timeout:'移交超时 警徽销毁', departure:'持徽者离场 警徽销毁',
    lost_vote_right:'持徽者失去投票权 警徽销毁', unclaimed:'无人当选 警徽弃置', election_cancelled:'竞选取消 警徽弃置',
};
type Describe = (event: Fields, previous?: Period) => Bulletin;
const catalog: Record<string, Describe> = {
    window_opened(m, previous) {
        const phase = String(m.phase), period = periodOf(m);
        const caption = {phase, period, windowId: isId(m.window_id) ? m.window_id : undefined};
        const speakers = seats(m.speaker);
        let text = phaseNames[phase] ?? '新行动窗口';
        if (speakers.length) text += ' ' + listed(speakers);
        if (period && previous && period !== previous) {
            const night = period.startsWith('night/');
            return {...cue(`第 ${night ? m.night : m.day} ${night ? '夜 入夜' : '天 日出'} ${text}`,
                night ? 'night' : 'sunrise', night ? 'night' : 'day', speakers), ...caption};
        }
        return {...cue(text, speakers.length ? 'speech' : 'window', speakers.length ? 'speaking' : phaseGlyphs[phase] ?? 'judge', speakers), ...caption};
    },
    death: m => cue(seat(m.seat) + ' 出局', 'out', 'out', seats(m.seat)),
    card_revealed(m) {
        const known = typeof m.role === 'string' && Object.hasOwn(roles, m.role);
        return {...cue(seat(m.seat) + ' 亮牌 ' + roleName(m.role), 'reveal', 'hand', seats(m.seat)),
            role: known ? m.role as RoleId : undefined};
    },
    public_skill_used(m) {
        const targets = Array.isArray(m.targets) ? seats(...m.targets) : [];
        const [motion, glyph] = Object.hasOwn(skillEffects, String(m.skill)) ? skillEffects[String(m.skill)] : ['skill', 'judge'] as const;
        const text = seat(m.actor) + ' 发动 ' + skillName(m.skill) + (targets.length ? ' 目标 ' + listed(targets) : '');
        return cue(text, motion, glyph, seats(m.actor, ...targets));
    },
    ballots(m) {
        const affected: unknown[] = [];
        const votes: [number,number][] = [];
        if (Array.isArray(m.votes)) {
            for (const vote of m.votes) {
                if (!vote || typeof vote !== 'object') continue;
                affected.push(vote.seat);
                if (vote.submission === 'cast') {
                    affected.push(vote.target);
                    const [from] = seats(vote.seat), [to] = seats(vote.target);
                    if (from !== undefined && to !== undefined) votes.push([from,to]);
                }
            }
        }
        const title = (m.kind === 'sheriff' ? '警长' : '放逐') + (m.round === 1 ? '重投' : '投票');
        return {...cue(title + ' 公开票型', 'ballots', 'vote', seats(...affected)), votes};
    },
    crow_votes_added(m) {
        return cue((m.round ? '放逐 PK' : '放逐') + ' 乌鸦加票：' + seat(m.target) + ' 增加 ' + m.extra_votes + ' 票', 'ballots', 'crow_curse', seats(m.target));
    },
    vote_result(m) {
        const targets = Array.isArray(m.seats) ? seats(...m.seats) : [];
        const result = verdicts[String(m.result)] ?? '投票裁定';
        return cue([result, listed(targets)].filter(Boolean).join(' '), 'verdict', m.result === 'elected' ? 'signup' : 'vote', targets);
    },
    badge_changed(m) {
        const affected = seats(m.previous, m.holder);
        if (m.holder == null) return cue([listed(affected), badgeLoss[String(m.reason)] ?? '警徽已离席'].filter(Boolean).join(' '), 'discard', 'withdraw', affected);
        if (m.previous != null) return cue(seat(m.previous) + ' 将警徽移交给 ' + seat(m.holder), 'transfer', 'signup', affected);
        return cue(seat(m.holder) + ' 接任警长 获得警徽', 'badge', 'signup', affected);
    },
    game_ended(m) {
        const winners = Array.isArray(m.winning_factions) ? m.winning_factions.map(id => factions[String(id)]).filter(Boolean) : [];
        const text = m.reason === 'victory' ? (winners.length ? winners.join(' ') + ' 获胜' : '本局已分出胜负') :
            outcomeNames[String(m.reason)] ?? '本局已结束';
        return cue(text, 'end', 'deck');
    },
};

export function judgeEvent(event: Fields, previous?: Period): Bulletin | undefined {
    const key = String(event.event);
    if (Object.hasOwn(catalog, key)) return catalog[key](event, previous);
}

function skillChoiceText(record: Fields) {
    const origin = object(record.source) ? record.source.origin : undefined;
    const parts = [(origin && origin !== 'role' ? sourceName(origin) + '的' : '') + skillName(record.skill)];
    if (Array.isArray(record.targets) && record.targets.length) parts.push('目标 ' + seatList(record.targets));
    if (record.selected_skill) parts.push('赠予' + skillName(record.selected_skill));
    if (Array.isArray(record.helpers) && record.helpers.length) parts.push('邀请 ' + seatList(record.helpers));
    if (typeof record.direction === 'string') parts.push(choices[record.direction] ?? record.direction);
    return parts.join('，');
}

/** Describe the server's current private submission independently of the last transport receipt. */
export function submissionText(row: Fields): string {
    switch (row.action) {
        case 'use_skill': return skillChoiceText(row);
        case 'vote': return row.target === null ? '弃权' : '投票给 ' + seatName(row.target);
        case 'sheriff_candidacy': return row.standing ? '已参选' : '未参选';
        case 'decision': return '邀请 ' + row.decision_id + ' · ' + (row.choice === 'reject' ? '拒绝' : choices[String(row.choice)] ?? row.choice);
        default: return actions[String(row.action)] ?? String(row.action);
    }
}

/** Only current private submissions can supply targets. A formal withdrawal has no submission row. */
export function turnResult(phase: string, submitted: Fields[], acceptedKey?: string) {
    if (acceptedKey==='sheriff_candidacy' && (phase==='sheriff_speech' || phase==='tie_speech'))
        return {title:'已退水',hint:'等待其他候选人发言。'};
    if (!submitted.length) return;
    if (submitted.length>1) return {title:`已提交 ${submitted.length} 项行动`,hint:'可在「本窗已提交」中查看详情。'};
    const row=submitted[0];
    switch (row.action) {
        case 'vote':
            return {title:row.target===null ? '已弃权' : '已投给 '+seatName(row.target),hint:'等待其他玩家投票。'};
        case 'sheriff_candidacy':
            return {title:row.standing ? '已上警' : '已选择不上警',hint:'等待报名结束。'};
        case 'use_skill': {
            const targets=Array.isArray(row.targets) ? row.targets : [];
            const inspect=row.skill==='inspect_alignment' || row.skill==='inspect_role';
            const title=inspect && targets.length===1 ? '已选择查验 '+seatName(targets[0]) : '已提交'+skillName(row.skill);
            const hint=targets.length && !inspect ? '目标 '+seatList(targets) : phase==='night_actions' ? '等待夜间行动结束。' : '等待本轮行动结束。';
            return {title,hint};
        }
        case 'decision': return {title:'已答复',hint:submissionText(row)};
        case 'pass': return {title:'已放弃剩余行动',hint:'等待本轮行动结束。'};
        default: return {title:'已提交',hint:submissionText(row)};
    }
}

export function knowledgeText(record: Fields): string {
    const period = periodOf(record);
    const when = period ? (period.startsWith('night/') ? `第 ${record.night} 夜` : `第 ${record.day} 天`) + ' · ' : '';
    const target = seatName(record.target);
    if (record.kind === 'skill_received') return when + '你收到了一次性技能：' + skillName(record.skill);
    if (record.kind === 'witch_wounds' && Array.isArray(record.targets))
        return when + (record.targets.length ? '刀口为 ' + seatList(record.targets) : '空刀');
    if (record.kind === 'skill_choice') return when + '已提交' + skillChoiceText(record);
    if (record.kind === 'cooperative_poison_result')
        return when + '对 ' + target + ' 的协作毒药' + (record.approved ? '获批' : '未获批');
    if (typeof record.role === 'string') return when + target + ' 为' + roleName(record.role);
    if (record.faction != null) return when + target + ' 为' + (factions[String(record.faction)] ?? record.faction) + '阵营';
    if (typeof record.paired_target === 'number' && typeof record.contains_wolf === 'boolean')
        return when + target + ' 与' + seatName(record.paired_target) + (record.contains_wolf ? ' 中有狼' : ' 中无狼');
    return '获得新的私有记录';
}

export function privateKnowledge(event: Fields): Bulletin | undefined {
    // The action card acknowledges the choice. Keep it in private history without delaying the actual result.
    if (event.event !== 'knowledge' || event.kind === 'skill_choice') return;
    if (event.kind === 'skill_received') return cue(knowledgeText(event), 'knowledge', 'grant_skill');
    const affected = seats(event.target, event.paired_target, ...(Array.isArray(event.targets) ? event.targets : []));
    const glyph = event.kind === 'witch_wounds' ? 'wolf_attack' :
        event.kind === 'cooperative_poison_result' ? 'cooperative_poison' : 'inspect_role';
    return cue(knowledgeText(event), 'knowledge', glyph, affected);
}

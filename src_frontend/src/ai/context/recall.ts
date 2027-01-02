import { compareSeq, object, type Board, type Fields } from '../../protocol/messages.ts';
import type { EvidenceFrame, campaignEvidence } from '../../protocol/snapshot-evidence.ts';
import type { HistoryEntry } from '../../protocol/history.ts';
import { dictionaries, Language } from '../../i18n/index.ts';
import { visibleHistory, windowTimeline, type Memory, type WindowClock } from './history.ts';

export type RecallSearch = {query:string; period?:string; speaker?:number; channel?:string};
export type RecallRequest = string | Partial<RecallSearch>;
export const periodPattern = /^(day|night)\/[1-9]\d*$/;
export const recallChannels = ['game','faction','collaboration'] as const;

/** Retain only search fields, never a restored page's contents or storage metadata. */
export function searchFields(input:Fields | string): RecallSearch {
    if (typeof input === 'string') return {query:input.trim()};
    const search:RecallSearch = {query:typeof input.query === 'string' ? input.query.trim() : ''};
    if (typeof input.period === 'string') search.period = input.period;
    if (typeof input.speaker === 'number') search.speaker = input.speaker;
    if (typeof input.channel === 'string') search.channel = input.channel;
    return search;
}

export function hasChatFilter(search:RecallSearch) {
    return search.speaker !== undefined || search.channel !== undefined;
}

/** Parse model commands once. Free-text searches and stream references remain verbatim. */
export function recallQuery(query:string, language:Language) {
    const {messages} = dictionaries[language];
    const window = /^(?:窗口|視窗|枠|window)\s*(\d+)$/i.exec(query)?.[1];
    const seat = /^(?:seat\s*#?|#)(\d+)$/i.exec(query)?.[1] ?? /^(\d+)\s*(?:号|號|番)(?:席)?$/.exec(query)?.[1];
    const command = language === Language.English ? query.toLowerCase() : query;
    return {window,seat,election:command===messages.electionQuery,earlier:command===messages.earlierQuery,gift:command===messages.giftQuery};
}

function matchingEvents(rows: Memory[], filters: RecallSearch, language:Language) {
    const {query:search,period,speaker,channel} = filters;
    const {seat,window,gift,election} = recallQuery(search,language);
    if (election) return {hits:[],unknownPeriod:false};
    const skills = dictionaries[language].skillText;
    const term = search.toLowerCase();
    const exactSkill = Object.values(skills).some(skill=>skill.name.toLowerCase()===term);
    const skillName = (id:unknown) => typeof id==='string' && Object.hasOwn(skills,id)
        ? skills[id as keyof typeof skills].name.toLowerCase() : undefined;
    const receipts = new Set<string>();
    const reference=/^(public|private)#(\d+)$/.exec(search);
    let unknownPeriod = false;
    const matches = ({event,source}:Memory) => {
        if (reference) return source===reference[1] && event.seq===reference[2];
        if (seat) {
            const n=Number(seat);
            return [event.seat,event.actor,event.speaker,event.target,event.paired_target,event.holder,event.previous].includes(n)
                || event.kind === 'skill_acquired' && object(event.source) && event.source.seat === n
                || [event.targets,event.seats,event.helpers].some(group=>Array.isArray(group) && group.includes(n))
                || Array.isArray(event.votes) && event.votes.some(v=>object(v) && (v.seat===n || v.target===n));
        }
        if (window) return event.window_id === window || event.observed_window === window;
        const name = skillName(event.skill);
        if (event.kind === 'skill_received') {
            // An out-of-period gift cannot stand in for a matching use during the requested night.
            if ((period === undefined || period === event.period) && typeof event.skill_instance_id==='string')
                receipts.add(event.skill_instance_id);
            if (gift || !exactSkill && name?.includes(term)) return true;
        }
        if (skillName(event.selected_skill)===term) return true;
        // A name lookup lists a gift once. Its later use is still addressable by stream or window.
        if (name===term) return event.kind!=='skill_choice' || typeof event.skill_instance_id!=='string' || !receipts.has(event.skill_instance_id);
        // A localized skill name can also be part of an unrelated wire key, e.g. poison in cooperative_poison.
        if (exactSkill) return typeof event.text==='string' && event.text.includes(search);
        return !search || [event.text,event.event,event.channel,event.skill,event.selected_skill,event.kind].some(value=>typeof value==='string' && value.includes(search));
    };
    const hits = rows.filter(row => {
        const {event} = row;
        if (hasChatFilter(filters) && (event.event !== 'chat' || speaker !== undefined && event.seat !== speaker ||
            channel !== undefined && event.channel !== channel)) return false;
        if (!matches(row)) return false;
        if (period === undefined || period === event.period) return true;
        if (event.period == null) unknownPeriod = true;
        return false;
    });
    return {hits,unknownPeriod};
}

const PAGE_SIZE = 24;
export type RecallCursor = {public?:string | null; private?:string | null; version?:string | null};
type RecalledSnapshot = ReturnType<typeof campaignEvidence>[number] | EvidenceFrame;

export function recallPage(rows: HistoryEntry[], request: RecallRequest, before?: RecallCursor, snapshots?: RecalledSnapshot[],
    participants: Board['participants'] = [], language:Language = Language.Simplified, board?:WindowClock) {
    const filters = searchFields(request);
    const windows = windowTimeline(rows,board);
    const memory = recallQuery(filters.query,language).election ? [] : visibleHistory(rows,participants,undefined,windows);
    return recallVisible(memory,filters,before,snapshots,language,windows);
}

export function recallVisible(rows: Memory[], request: RecallRequest, before?: RecallCursor, snapshots?: RecalledSnapshot[],
    language:Language = Language.Simplified, windows?:ReturnType<typeof windowTimeline>) {
    const filters = searchFields(request);
    const {hits,unknownPeriod} = matchingEvents(rows,filters,language);
    const streamHits = (stream: HistoryEntry['stream']) => {
        const limit = before?.[stream];
        return hits.filter(row => row.source === stream && limit !== null &&
            (limit === undefined || compareSeq(String(row.event.seq),limit)<0));
    };
    const pub = streamHits('public'), priv = streamHits('private');
    const version = before?.version;
    let unknown = unknownPeriod;
    const frames = snapshots?.filter(frame => {
        if (hasChatFilter(filters) || version === null || version !== undefined && BigInt(frame.version)>=BigInt(version)) return false;
        if (filters.period === undefined) return true;
        const period = windows?.get(frame.window)?.period;
        if (!period) unknown = true;
        return period === filters.period;
    }) ?? [];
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
    return {entries, snapshots:snapshots ? pageFrames : undefined, next, unknownPeriod:unknown || undefined};
}

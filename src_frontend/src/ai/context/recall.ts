import { compareSeq, object, type Board } from '../../protocol/messages.ts';
import type { EvidenceFrame, campaignEvidence } from '../../protocol/snapshot-evidence.ts';
import type { HistoryEntry } from '../../protocol/history.ts';
import { dictionaries, Language } from '../../i18n/index.ts';
import { visibleHistory, type Memory } from './history.ts';

/** Parse model commands once. Free-text searches and stream references remain verbatim. */
export function recallQuery(query:string, language:Language) {
    const {messages} = dictionaries[language];
    const window = /^(?:窗口|視窗|枠|window)\s*(\d+)$/i.exec(query)?.[1];
    const seat = /^(?:seat\s*#?|#)(\d+)$/i.exec(query)?.[1] ?? /^(\d+)\s*(?:号|號|番)(?:席)?$/.exec(query)?.[1];
    const command = language === Language.English ? query.toLowerCase() : query;
    return {window,seat,election:command===messages.electionQuery,earlier:command===messages.earlierQuery,gift:command===messages.giftQuery};
}

function matchingEvents(rows: Memory[], search: string, language:Language) {
    const {seat,window,gift,election} = recallQuery(search,language);
    if (election) return [];
    const skills = dictionaries[language].skillText;
    const term = search.toLowerCase();
    const skillName = (id:unknown) => typeof id==='string' && Object.hasOwn(skills,id)
        ? skills[id as keyof typeof skills].name.toLowerCase() : undefined;
    const receipts = new Set<string>();
    const reference=/^(public|private)#(\d+)$/.exec(search);
    return rows.filter(({event,source}) => {
        if (reference) return source===reference[1] && event.seq===reference[2];
        if (seat) {
            const n=Number(seat);
            return [event.seat,event.actor,event.speaker,event.target,event.paired_target,event.holder,event.previous].includes(n)
                || [event.targets,event.seats,event.helpers].some(group=>Array.isArray(group) && group.includes(n))
                || Array.isArray(event.votes) && event.votes.some(v=>object(v) && (v.seat===n || v.target===n));
        }
        if (window) return event.window_id === window || event.observed_window === window;
        const name = skillName(event.skill);
        if (event.kind === 'skill_received') {
            if (typeof event.skill_instance_id==='string') receipts.add(event.skill_instance_id);
            if (gift || name?.includes(term)) return true;
        }
        if (skillName(event.selected_skill)===term) return true;
        // A name lookup lists a gift once. Its later use is still addressable by stream or window.
        if (name===term) return event.kind!=='skill_choice' || typeof event.skill_instance_id!=='string' || !receipts.has(event.skill_instance_id);
        return !search || [event.text,event.event,event.channel,event.skill,event.selected_skill,event.kind].some(value=>typeof value==='string' && value.includes(search));
    });
}

const PAGE_SIZE = 24;
export type RecallCursor = {public?:string | null; private?:string | null; version?:string | null};
type RecalledSnapshot = ReturnType<typeof campaignEvidence>[number] | EvidenceFrame;

export function recallPage(rows: HistoryEntry[], query: string, before?: RecallCursor, snapshots?: RecalledSnapshot[],
    participants: Board['participants'] = [], language:Language = Language.Simplified) {
    return recallVisible(recallQuery(query,language).election ? [] : visibleHistory(rows,participants),query,before,snapshots,language);
}

export function recallVisible(rows: Memory[], query: string, before?: RecallCursor, snapshots?: RecalledSnapshot[], language:Language = Language.Simplified) {
    const hits = matchingEvents(rows,query,language);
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

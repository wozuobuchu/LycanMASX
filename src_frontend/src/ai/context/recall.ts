import { compareSeq, object, type Board } from '../../protocol/messages.ts';
import type { EvidenceFrame, campaignEvidence } from '../../protocol/snapshot-evidence.ts';
import type { HistoryEntry } from '../../protocol/history.ts';
import { dictionaries, Language } from '../../i18n/index.ts';
import { visibleHistory, type Memory } from './history.ts';

/** Parse model commands once. Free-text searches and stream references remain verbatim. */
export function recallQuery(query:string, language:Language) {
    const {messages} = dictionaries[language];
    const window = /^(?:窗口|視窗|枠|window)\s*(\d+)$/i.exec(query)?.[1];
    const seat = /^(?:seat\s*|#)(\d+)$/i.exec(query)?.[1] ?? /^(\d+)\s*(?:号|號|番)(?:席)?$/.exec(query)?.[1];
    return {window,seat,election:query===messages.electionQuery,earlier:query===messages.earlierQuery,gift:query===messages.giftQuery};
}

function matchingEvents(rows: Memory[], search: string, language:Language) {
    const {seat,window,gift} = recallQuery(search,language);
    const skills = dictionaries[language].skillText;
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
        if (event.kind === 'skill_received' && gift) return true;
        if (event.kind === 'skill_received' && typeof event.skill === 'string' && Object.hasOwn(skills,event.skill) &&
            skills[event.skill as keyof typeof skills].name.includes(search)) return true;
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
    const hits = recallQuery(query,language).election ? [] : matchingEvents(rows,query,language);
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

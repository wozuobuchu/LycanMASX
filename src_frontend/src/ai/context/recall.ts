import { compareSeq, object, type Board } from '../../protocol/messages.ts';
import type { EvidenceFrame, campaignEvidence } from '../../protocol/snapshot-evidence.ts';
import type { HistoryEntry } from '../../protocol/history.ts';
import { skills, type SkillId } from '../../data/catalog.ts';
import { visibleHistory, type Memory } from './history.ts';

function matchingEvents(rows: Memory[], search: string) {
    const seat = /^(\d+)\s*号(?:席)?$/.exec(search);
    const window = /^窗口\s*(\d+)$/.exec(search);
    const reference=/^(public|private)#(\d+)$/.exec(search);
    return rows.filter(({event,source}) => {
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
export type RecallCursor = {public?:string | null; private?:string | null; version?:string | null};
type RecalledSnapshot = ReturnType<typeof campaignEvidence>[number] | EvidenceFrame;

export function recallPage(rows: HistoryEntry[], query: string, before?: RecallCursor, snapshots?: RecalledSnapshot[],
    participants: Board['participants'] = []) {
    return recallVisible(query === '警选' ? [] : visibleHistory(rows,participants),query,before,snapshots);
}

export function recallVisible(rows: Memory[], query: string, before?: RecallCursor, snapshots?: RecalledSnapshot[]) {
    const hits = query === '警选' ? [] : matchingEvents(rows,query);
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

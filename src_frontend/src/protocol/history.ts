import { compareSeq, UINT64_MAX, type GameEvent, type Pair } from './messages.ts';

export type HistoryEntry = { stream: 'public' | 'private'; event: GameEvent; live?: boolean };
export const LIVE_EVENTS_PER_STREAM = 750;

/** Events use separate uint64 serial numbers for the public and each private stream. */
export function follows(seq:string, previous:string) {
    return BigInt(seq) === ((BigInt(previous) + 1n) & UINT64_MAX);
}

export type Waters = {public?: string; private?: string};
export function evidenceWaters(rows: HistoryEntry[]): Waters {
    const water: Waters = {};
    for (const {stream,event} of rows) water[stream] = event.seq;
    return water;
}

/** A replay may fill a hole without changing either high water or the length of a full stream. */
export function hasBackfill(before: HistoryEntry[], after: HistoryEntry[]) {
    const high = evidenceWaters(before);
    const seen = {public:new Set<string>(), private:new Set<string>()};
    for (const {stream,event} of before) seen[stream].add(event.seq);
    return after.some(({stream,event}) => {
        const limit = high[stream];
        return limit !== undefined && !seen[stream].has(event.seq) && compareSeq(event.seq,limit) <= 0;
    });
}

/** Chat can advance ahead of the paired snapshot. Each stream has its own serial number. */
export function evidenceLimit(pair: Pair, rows: HistoryEntry[]) {
    const water = evidenceWaters(rows);
    const high = (paired:string, live?:string) => live && compareSeq(live,paired)>0 ? live : paired;
    return {public:high(pair.room.public_seq,water.public), private:high(pair.self.private_seq,water.private)};
}

export function historyAtDecision(pair: Pair, delivered: HistoryEntry[], archived: HistoryEntry[], limit = evidenceLimit(pair,delivered)) {
    if (delivered === archived) return delivered;
    // A storage gap can leave live events missing from the archive. Prefer the delivered copy on overlap.
    const streams = {public:new Map<string,HistoryEntry>(), private:new Map<string,HistoryEntry>()};
    for (const row of archived) {
        if (compareSeq(row.event.seq,limit[row.stream])<=0) streams[row.stream].set(row.event.seq,row);
    }
    for (const row of delivered) streams[row.stream].set(row.event.seq,row);
    return Object.values(streams).flatMap(rows=>[...rows.values()].sort((a,b)=>compareSeq(a.event.seq,b.event.seq)));
}

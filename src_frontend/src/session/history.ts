import { compareSeq, type Cursor, type Batch } from '../protocol/messages.ts';
import { follows, LIVE_EVENTS_PER_STREAM, type HistoryEntry } from '../protocol/history.ts';

export function mergeHistory(history:HistoryEntry[], items:HistoryEntry[], memberName:(id:unknown)=>string|undefined) {
    const streams = {public: new Map<string,HistoryEntry>(), private: new Map<string,HistoryEntry>()};
    // Each previously merged stream is ordered. A replay can fill holes before the last event.
    const last: Partial<Record<HistoryEntry['stream'],string>> = {};
    const unordered = new Set<HistoryEntry['stream']>();
    for (const row of history) {
        streams[row.stream].set(row.event.seq, row);
        last[row.stream] = row.event.seq;
    }
    for (const item of items) {
        const rows = streams[item.stream];
        const event = item.event;
        const previous = rows.get(event.seq);
        if (!previous) {
            const tail = last[item.stream];
            if (tail !== undefined && compareSeq(event.seq,tail)<0) unordered.add(item.stream);
            last[item.stream] = event.seq;
        }
        const name = event.name ?? previous?.event.name ?? memberName(event.sender ?? event.user_id);
        // Duplicate deliveries retain the original live/recovered classification for AI replies.
        const live = previous ? previous.live : item.live;
        rows.set(event.seq,{...item,live,event:name===undefined ? event : {...event,name}});
    }
    return (['public','private'] as const).flatMap(stream => {
        const rows = [...streams[stream].values()];
        if (unordered.has(stream)) rows.sort((a,b) => compareSeq(a.event.seq,b.event.seq));
        return rows.slice(-LIVE_EVENTS_PER_STREAM);
    });
}

/** A replay establishes the suffix. A live gap requires a repair, never a jump forward. */
export function advanceCursor(cursor:Cursor | undefined, batch:Batch) {
    if (!cursor || cursor.game_id !== batch.game_id ||
        (batch.stream === 'private' && cursor.private_stream_id !== batch.private_stream_id)) return;
    const key = batch.stream === 'public' ? 'public_seq' : 'private_seq';
    if (batch.event === 'sync_batch') {
        cursor[key] = batch.water;
        return batch.truncated ? 'gap' : undefined;
    }
    for (const event of batch.events) {
        if (follows(event.seq,cursor[key])) cursor[key] = event.seq;
        else if (compareSeq(event.seq,cursor[key]) > 0) return 'recover';
    }
    if (compareSeq(batch.water,cursor[key]) > 0) return 'recover';
}

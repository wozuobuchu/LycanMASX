import { compareSeq, type Board, type Fields } from '../../protocol/messages.ts';
import type { HistoryEntry, Waters } from '../../protocol/history.ts';
import { fields, anonymousGift, eventFields } from './visibility.ts';

const RECENT_EVENTS = 16;
const EARLIER_EVENTS = 32;
const EARLIER_CHAT_CODEPOINTS = 32;

export type Memory = {source: HistoryEntry['stream']; event: Fields};

/** Keep tracking windows across the omitted prefix so deaths and reveals retain their provenance. */
export function visibleHistory(rows: HistoryEntry[], participants: Board['participants'], skip = {public:0,private:0}) {
    const remaining = {...skip};
    let publicSeq: bigint | undefined;
    let observedWindow: unknown = null;
    const memory:Memory[] = [];
    for (const {stream,event} of rows) {
        if (stream === 'public') {
            const seq = BigInt(event.seq);
            if (publicSeq === undefined || BigInt.asUintN(64,publicSeq+1n) !== seq) observedWindow = null;
            if (event.event === 'window_opened') observedWindow = event.window_id;
            publicSeq = seq;
        }
        if (remaining[stream]-- > 0) continue;
        const visible = anonymousGift(fields(event,eventFields));
        if (stream === 'public' && (event.event === 'death' || event.event === 'card_revealed'))
            visible.observed_window = observedWindow;
        if (['member_joined','member_left','member_kicked','host_changed'].includes(event.event)) {
            const player = participants.find(p => p.user_id === event.user_id);
            if (player) visible.seat = player.seat;
        }
        memory.push({source:stream,event:visible});
    }
    return memory;
}

export function promptHistory(rows:HistoryEntry[], participants:Board['participants'], previous:Waters, speech:boolean, recall:boolean) {
    const totals = {public:0,private:0}, fresh = {public:0,private:0};
    for (const {stream,event} of rows) {
        totals[stream]++;
        const since = previous[stream];
        if (since === undefined || compareSeq(event.seq,since)>0) fresh[stream]++;
    }
    const tail = RECENT_EVENTS + EARLIER_EVENTS;
    const memory = visibleHistory(rows,participants,{
        public: speech || recall ? 0 : totals.public - tail,
        private: recall ? 0 : totals.private - tail,
    });
    const events: Record<Memory['source'],Fields[]> = {public:[],private:[]};
    for (const row of memory) events[row.source].push(row.event);
    const history = (['public','private'] as const).map(source => {
        const stream = events[source];
        // Retain sequence numbers so an excerpt can be recalled verbatim.
        return {source, water:stream.at(-1)?.seq, since:previous[source], newCount:fresh[source],
            earlierCount:Math.max(0,totals[source]-RECENT_EVENTS),
            earlier:stream.slice(-tail,-RECENT_EVENTS).map(event =>
                event.event === 'chat' ? {...event,text:Array.from(String(event.text)).slice(0,EARLIER_CHAT_CODEPOINTS).join('')} : event),
            recent:stream.slice(-RECENT_EVENTS)};
    });
    return {history,memory,publicEvents:events.public};
}

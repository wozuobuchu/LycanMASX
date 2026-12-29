import { compareSeq, type Board, type Fields } from '../../protocol/messages.ts';
import { follows, type HistoryEntry, type Waters } from '../../protocol/history.ts';
import { periodOf, type Period } from '../../protocol/period.ts';
import { fields, anonymousGift, eventFields } from './visibility.ts';

const RECENT_EVENTS = 16;
const EARLIER_EVENTS = 32;
const EARLIER_CHAT_CODEPOINTS = 32;

export type Memory = {source: HistoryEntry['stream']; event: Fields};
export type WindowClock = Pick<Board,'window_id'|'day'|'night'|'phase'>;

/** Explicit window IDs can join the two streams. Their sequence numbers never can. */
export function windowTimeline(rows: HistoryEntry[], board?: WindowClock) {
    const windows = new Map<string,{period:Period; phase?:string} | null>();
    const add = (event:Fields) => {
        const id = event.window_id, period = periodOf(event);
        if (typeof id !== 'string' || !period) return;
        const phase = typeof event.phase === 'string' ? event.phase : undefined;
        const old = windows.get(id);
        if (old === null) return;
        windows.set(id,old && (old.period !== period || old.phase && phase && old.phase !== phase)
            ? null : {period,phase:phase ?? old?.phase});
    };
    for (const {stream,event} of rows) if (stream === 'public' && event.event === 'window_opened') add(event);
    if (board) add(board);
    return windows;
}

/** Keep tracking windows across the omitted prefix so deaths and reveals retain their provenance. */
export function visibleHistory(rows: HistoryEntry[], participants: Board['participants'], skip = {public:0,private:0},
    windows = windowTimeline(rows)) {
    const remaining = {...skip};
    let publicSeq: string | undefined;
    let observedWindow: unknown = null;
    const memory:Memory[] = [];
    for (const {stream,event} of rows) {
        if (stream === 'public') {
            const seq = event.seq;
            if (publicSeq === undefined || !follows(seq,publicSeq)) observedWindow = null;
            if (event.event === 'window_opened') observedWindow = event.window_id;
            publicSeq = seq;
        }
        if (remaining[stream]-- > 0) continue;
        const visible = anonymousGift(fields(event,eventFields));
        // The roster already provides this ID. Keep it when the seat or its mapping is unknown.
        if (event.event === 'chat' && typeof event.sender === 'string' &&
            participants.some(p => p.seat === event.seat && p.user_id === event.sender)) delete visible.sender;
        // A knowledge report can arrive in a later period than the action it references.
        // Death and reveal only have an observation boundary, never a proven event time.
        if (event.event === 'knowledge') {
            if ('day' in event || 'night' in event) visible.period = periodOf(event) ?? null;
        } else if (event.event === 'chat' || typeof event.window_id === 'string') {
            const window = typeof event.window_id === 'string' ? windows.get(event.window_id) : undefined;
            visible.period = window?.period ?? null;
            if (event.event === 'chat' && window?.phase) visible.phase = window.phase;
        }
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

function excerpt(event:Fields) {
    if (event.event !== 'chat') return event;
    const points = Array.from(String(event.text));
    return points.length <= EARLIER_CHAT_CODEPOINTS ? event :
        {...event,text:points.slice(0,EARLIER_CHAT_CODEPOINTS).join(''),truncated:true};
}

export function promptHistory(rows:HistoryEntry[], participants:Board['participants'], previous:Waters,
    recall:boolean, board?:WindowClock) {
    const totals = {public:0,private:0}, fresh = {public:0,private:0};
    for (const {stream,event} of rows) {
        totals[stream]++;
        const since = previous[stream];
        if (since === undefined || compareSeq(event.seq,since)>0) fresh[stream]++;
    }
    const tail = RECENT_EVENTS + EARLIER_EVENTS;
    const memory = visibleHistory(rows,participants,{
        // Ballot facts and speech progress need the unabridged public stream.
        public: 0,
        private: recall ? 0 : totals.private - tail,
    },windowTimeline(rows,board));
    const events: Record<Memory['source'],Fields[]> = {public:[],private:[]};
    for (const row of memory) events[row.source].push(row.event);
    const history = (['public','private'] as const).map(source => {
        const stream = events[source];
        // Retain sequence numbers so an excerpt can be recalled verbatim.
        return {source, water:stream.at(-1)?.seq, since:previous[source], newCount:fresh[source],
            earlierCount:Math.max(0,totals[source]-RECENT_EVENTS),
            omittedCount:Math.max(0,totals[source]-tail),
            earlier:stream.slice(-tail,-RECENT_EVENTS).map(excerpt),
            recent:stream.slice(-RECENT_EVENTS)};
    });
    return {history,memory,publicEvents:events.public};
}

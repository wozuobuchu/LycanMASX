import { compareSeq, type Batch, type Board, type Pair } from '../protocol/messages.ts';
import type { RoomEventObserver, RoomFeed } from '../protocol/feed.ts';
import { judgeEvent, periodOf, privateKnowledge, type Bulletin, type Period } from './judge-events.ts';

export const BULLETIN_MS = 2000;
export type Announcement = Bulletin & {seq: string; stream: Batch['stream']};

/** A queued phase description may have expired while a public vote or private result was playing. */
export function publicCue(item: Announcement | null, board: Pick<Board, 'phase' | 'day' | 'night' | 'speaker' | 'window_id'> | null) {
    if (item?.stream !== 'public') return null;
    if (!item.phase) return item;
    if (!board || item.phase !== board.phase || (item.period && item.period !== periodOf(board))) return null;
    // Consecutive night steps can share the same phase, date and speaker.
    if (item.windowId !== undefined && item.windowId !== board.window_id) return null;
    if (item.seats.length && !item.seats.includes(board.speaker ?? -1)) return null;
    return item;
}

/** One observer lives for one visible table on one connection. */
export class JudgePlayback implements RoomEventObserver {
    private scope = '';
    private game: string | null = null;
    private privateStream?: string;
    private water = {public:'0', private:'0'};
    private period?: Period;
    private current?: Announcement;
    private queue: Announcement[] = [];
    private timer?: ReturnType<typeof setTimeout>;
    private show: (item: Announcement | null) => void;

    constructor(show: (item: Announcement | null) => void) {
        this.show = show;
    }

    snapshot(pair: Pair, opening: readonly Batch[], historical?: WeakSet<Batch>) {
        const {room, self} = pair;
        const scope = JSON.stringify([room.room_id, room.game_id, self.private_stream_id]);
        if (scope === this.scope) return this.skipExpired(pair);
        this.clear();
        this.scope = scope;
        this.game = room.game_id;
        this.privateStream = self.private_stream_id;
        if (opening.length) {
            this.water = {public:'0', private:'0'};
            this.period = 'start';
            for (const batch of opening) this.batch(batch, batch.event === 'event_batch' && !historical?.has(batch));
            // Either stream may have advanced before the first complete pair was delivered.
            if (compareSeq(room.public_seq, this.water.public) > 0) this.water.public = room.public_seq;
            if (compareSeq(self.private_seq, this.water.private) > 0) this.water.private = self.private_seq;
            this.skipExpired(pair);
        } else {
            this.water = {public:room.public_seq, private:self.private_seq};
            this.period = room.current_game ? periodOf(room.current_game) : undefined;
        }
    }

    private skipExpired({room, self}: Pair) {
        // Events may lead the board. Compare each stream to its own snapshot watermark.
        // Settlement hides the hand and all window captions, but public results still play.
        const expired = (item: Announcement) => item.stream === 'private'
            ? !room.current_game && compareSeq(item.seq,self.private_seq) <= 0
            : !!item.phase && compareSeq(item.seq,room.public_seq) <= 0 && !publicCue(item,room.current_game);
        if (this.queue.some(expired)) this.queue = this.queue.filter(item => !expired(item));
        if (this.current && expired(this.current)) {
            clearTimeout(this.timer);
            this.advance();
        }
    }

    batch(batch: Batch, live = batch.event === 'event_batch') {
        if (batch.game_id !== this.game || batch.stream === 'private' && batch.private_stream_id !== this.privateStream) return;
        const stream = batch.stream;
        for (const event of batch.events) {
            if (compareSeq(event.seq, this.water[stream]) <= 0) continue;
            this.water[stream] = event.seq;
            if (live) {
                const previous = this.period;
                const describe = () => stream === 'public' ? judgeEvent(event, previous) : privateKnowledge(event);
                const item = describe();
                // The queue and its timer survive locale changes. Only the rendered caption is recomputed.
                if (item) this.queue.push({...item, seq:event.seq, stream, get text() { return describe()!.text; }});
            }
            if (stream === 'public' && event.event === 'window_opened') this.period = periodOf(event) ?? this.period;
        }
        if (batch.event === 'sync_batch' && compareSeq(batch.water, this.water[stream]) > 0) this.water[stream] = batch.water;
        if (this.timer === undefined && this.queue.length) this.advance();
    }

    private advance() {
        const next = this.queue.shift();
        this.current=next;
        this.show(next ?? null);
        this.timer = next ? setTimeout(() => this.advance(), BULLETIN_MS) : undefined;
    }

    clear() {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.current=undefined;
        this.queue = [];
        this.scope = '';
        this.game = null;
        this.show(null);
    }
}

/** On return to the visible table, subscribe at the current water without replaying old banners. */
export function observePlayback(feed:RoomFeed, show:(item:Announcement|null)=>void) {
    const playback = new JudgePlayback(show);
    let unsubscribe:(()=>void) | undefined;
    function stop() {
        unsubscribe?.();
        unsubscribe = undefined;
        playback.clear();
    }
    function visibility() {
        if (document.hidden) stop();
        else unsubscribe ??= feed.observeEvents(playback);
    }
    visibility();
    document.addEventListener('visibilitychange',visibility);
    return () => {
        document.removeEventListener('visibilitychange',visibility);
        stop();
    };
}

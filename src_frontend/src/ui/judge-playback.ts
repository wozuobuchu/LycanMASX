import { compareSeq, type Batch, type Pair } from '../protocol/messages.ts';
import type { RoomEventObserver } from '../protocol/feed.ts';
import { judgeEvent, periodOf, privateKnowledge, type Bulletin, type Period } from './judge-events.ts';

export const BULLETIN_MS = 2000;
export type Announcement = Bulletin & {seq: string; stream: Batch['stream']};

/** A queued phase description may have expired while a public vote or private result was playing. */
export function publicCue(item: Announcement | null, board: Pick<NonNullable<Pair['room']['current_game']>, 'phase' | 'day' | 'night' | 'speaker'> | null) {
    if (item?.stream !== 'public') return null;
    if (!item.phase) return item;
    if (!board || item.phase !== board.phase || (item.period && item.period !== periodOf(board))) return null;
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
        if (scope === this.scope) {
            if (!room.current_game?.phase) return;
            // Events can lead the snapshot. Only discard window captions it has already overtaken.
            const expired = (item: Announcement) => item.phase && compareSeq(item.seq,room.public_seq)<=0
                && !publicCue(item,room.current_game);
            if (this.queue.some(expired)) this.queue=this.queue.filter(item=>!expired(item));
            if (this.current && expired(this.current)) {
                clearTimeout(this.timer);
                this.advance();
            }
            return;
        }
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
        } else {
            this.water = {public:room.public_seq, private:self.private_seq};
            this.period = room.current_game ? periodOf(room.current_game) : undefined;
        }
    }

    batch(batch: Batch, live = batch.event === 'event_batch') {
        if (batch.game_id !== this.game || batch.stream === 'private' && batch.private_stream_id !== this.privateStream) return;
        const stream = batch.stream;
        for (const event of batch.events) {
            if (compareSeq(event.seq, this.water[stream]) <= 0) continue;
            this.water[stream] = event.seq;
            if (live) {
                const item = stream === 'public' ? judgeEvent(event, this.period) : privateKnowledge(event);
                if (item) this.queue.push({...item, seq:event.seq, stream});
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

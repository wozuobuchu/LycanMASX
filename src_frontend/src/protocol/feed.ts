import { compareSeq, GameError, isId, object, type Batch, type Fields, type Member, type Pair, type Private, type Room } from './messages.ts';
import { RoomSync } from './sync.ts';

export type RoomEventObserver = {
    snapshot(pair: Pair, opening: readonly Batch[], historical?: WeakSet<Batch>): void;
    batch(batch: Batch): void;
};

const kinds = new Set(['room_snapshot', 'private_snapshot', 'event_batch', 'sync_batch']);
const groupFields = ['room_id', 'game_id', 'version', 'stream', 'water', 'private_stream_id', 'public_seq', 'private_seq'];

/** One feed belongs to one authenticated membership on one connection. */
export class RoomFeed {
    readonly sync = new RoomSync();
    readonly roomId: string;
    readonly userId: string;
    pair: Pair | null = null;
    deadline: number | null = null;
    private clockVersion = -1n;
    private nextClock?: {game:string; window:string; stream:string; version:bigint; deadline:number};
    private half: Room | null = null;
    private opening: Batch[] = [];
    // Keep only the waters and last public window that are newer than the paired snapshot.
    private ahead: Partial<Record<Batch['stream'], Batch>> = {};
    private observers = new Set<RoomEventObserver>();
    private pages?: { header: Fields; fragments: string[] };

    constructor(roomId: string, userId: string) {
        this.roomId = roomId;
        this.userId = userId;
    }

    /** Spectator chat has no game ID on the wire. A settlement changes its audience to the whole room. */
    get spectatorChatPending() {
        const pair = this.pair;
        if (!pair || !this.sync.needsBoard(pair)) return false;
        // A complete public half can confirm an unchanged audience, unless a newer announcement supersedes it.
        const room = this.half;
        return !room || room.game_id !== pair.room.game_id || room.running !== pair.room.running ||
            this.sync.needsBoard({...pair,room});
    }

    /** Recheck a pending confirmation against the latest complete membership and permissions. */
    permitsRoomOperation(before:Pair, op:string, target?:Member) {
        const current = this.pair;
        if (!current || this.half || this.sync.needsBoard(current) || current.room.room_id !== before.room.room_id ||
            current.room.game_id !== before.room.game_id || current.room.running !== before.room.running ||
            current.self.private_stream_id !== before.self.private_stream_id) return false;
        if (target && !current.room.members.some(m=>m.user_id===target.user_id && m.seat===target.seat)) return false;
        return current.self.room_operations.some(o=>o.op===op && (!target || o.target_ids?.includes(target.user_id)));
    }

    /** A frozen local read can continue until a change of window or history replay is known. */
    get pairingSameWindow() {
        const room = this.pair?.room;
        if (!room?.running || this.sync.waiting || this.sync.windowChanging) return false;
        // Page headers carry the game ID but no window ID. Actions still require a complete pair.
        const header = this.pages?.header;
        if (header?.kind === 'room_snapshot') return header.game_id === room.game_id;
        return !!this.half?.running && this.half.game_id === room.game_id && this.half.window_id === room.window_id;
    }

    observeEvents(observer: RoomEventObserver) {
        // Subscribing on return to the table starts at its current water, even mid-deal.
        const alreadyReceived = new WeakSet(this.opening);
        const subscription: RoomEventObserver = {
            batch: batch => observer.batch(batch),
            snapshot: (pair, opening) => observer.snapshot(pair, opening, alreadyReceived),
        };
        this.observers.add(subscription);
        if (this.pair) {
            observer.snapshot(this.pair, []);
            for (const checkpoint of Object.values(this.ahead)) observer.batch(checkpoint);
        }
        return () => { this.observers.delete(subscription); };
    }

    accepts(batch: Batch) {
        return this.pair?.room.game_id === batch.game_id && batch.room_id === this.roomId &&
            (batch.stream === 'public' || this.pair.self.private_stream_id === batch.private_stream_id);
    }

    receiveBatch(batch: Batch) {
        if (!this.pair || batch.room_id !== this.roomId) return;
        if (batch.stream === 'private' && batch.private_stream_id !== this.pair.self.private_stream_id) return;
        this.sync.announce(this.pair,batch);
        if (batch.game_id === this.pair.room.game_id) {
            const previous = this.ahead[batch.stream];
            const water = previous?.water ?? (batch.stream === 'public' ? this.pair.room.public_seq : this.pair.self.private_seq);
            if (compareSeq(batch.water, water) > 0) {
                let windows = previous?.events ?? [];
                if (batch.stream === 'public') {
                    for (const event of batch.events) {
                        if (event.event === 'window_opened' && compareSeq(event.seq, water) > 0) windows = [event];
                    }
                }
                this.ahead[batch.stream] = {...batch, event:'sync_batch', events:windows};
            }
            for (const observer of this.observers) observer.batch(batch);
        } else if (batch.event === 'event_batch' && isId(batch.version) && BigInt(batch.version) > BigInt(this.pair.room.version)) {
            // The server publishes opening events before the new game's paired snapshot.
            if (this.opening.length && this.opening[0].game_id !== batch.game_id) this.opening = [];
            this.opening.push(batch);
        }
    }

    publishSnapshot(previous: Pair | null, pair: Pair): Batch[] {
        const sameMember = previous && previous.self.private_stream_id === pair.self.private_stream_id;
        if (!sameMember || previous.room.game_id !== pair.room.game_id) this.ahead = {};
        else {
            for (const checkpoint of Object.values(this.ahead)) {
                const water = checkpoint.stream === 'public' ? pair.room.public_seq : pair.self.private_seq;
                if (compareSeq(water, checkpoint.water) >= 0) delete this.ahead[checkpoint.stream];
            }
        }
        const opening = sameMember && previous.room.game_id !== pair.room.game_id
            ? this.opening.filter(batch => batch.game_id === pair.room.game_id) : [];
        this.opening = this.opening.filter(batch => sameMember && batch.game_id !== pair.room.game_id && BigInt(batch.version) > BigInt(pair.room.version));
        for (const observer of this.observers) observer.snapshot(pair, opening);
        return opening;
    }

    private damaged(): never {
        this.pages = undefined;
        this.half = null;
        throw new GameError('incomplete_feed');
    }

    unpack(message: Fields): Fields | null {
        if (message.room_id !== this.roomId) return null;
        if (message.event !== 'page') {
            if (this.pages && kinds.has(String(message.event))) {
                if (isId(message.version) && BigInt(message.version) > BigInt(String(this.pages.header.version))) this.pages = undefined;
                else this.damaged();
            }
            return message;
        }
        if (!kinds.has(String(message.kind)) || !isId(message.version) || !(message.game_id === null || isId(message.game_id))
            || !Number.isSafeInteger(message.index) || typeof message.fragment !== 'string' || typeof message.last !== 'boolean') this.damaged();
        if (message.index === 0) {
            if (this.pages && BigInt(message.version) < BigInt(String(this.pages.header.version))) return null;
            // The first fragment already supersedes the old permissions, even if a later page is lost.
            if (message.kind === 'room_snapshot') this.sync.expect(BigInt(message.version));
            else if ((message.kind === 'event_batch' || message.kind === 'sync_batch') && this.pair &&
                (message.stream === 'public' || (message.stream === 'private' && message.private_stream_id === this.pair.self.private_stream_id)))
                this.sync.announce(this.pair,message);
            this.pages = {header: message, fragments: []};
        }
        const group = this.pages;
        if (!group || message.index !== group.fragments.length || message.kind !== group.header.kind
            || groupFields.some(key => group.header[key] !== message[key])) this.damaged();
        // The server budgets queued frames, not the total size of a paginated private history.
        group.fragments.push(message.fragment);
        if (!message.last) return null;
        this.pages = undefined;
        let result: unknown;
        try { result = JSON.parse(group.fragments.join('')); } catch { this.damaged(); }
        if (!object(result) || result.event !== message.kind || groupFields.some(key => key in message && result[key] !== message[key])) this.damaged();
        return result;
    }

    snapshot(message: Fields): Pair | null {
        if (!isId(message.version) || !(message.game_id === null || isId(message.game_id)) || !isId(message.public_seq)
            || !(message.remaining_ms === null || (typeof message.remaining_ms === 'number' && message.remaining_ms >= 0))) this.damaged();
        if (this.pair && BigInt(message.version) <= BigInt(this.pair.room.version)) return null;
        if (message.event === 'room_snapshot') {
            if (!Array.isArray(message.members) || !object(message.configuration)) this.damaged();
            this.half = message as Room;
            this.sync.expect(BigInt(message.version));
            this.sync.announce(this.pair,message);
            return null;
        }
        if (message.user_id !== this.userId || !isId(message.private_stream_id) || !isId(message.private_seq)
            || !Array.isArray(message.actions) || !object(message.chat)) this.damaged();
        const room = this.half;
        if (!room || room.game_id !== message.game_id || room.version !== message.version || room.window_id !== message.window_id
            || room.public_seq !== message.public_seq) this.damaged();
        this.half = null;
        const sameClock = this.pair?.room.game_id === room.game_id && this.pair.room.window_id === room.window_id &&
            this.pair.self.private_stream_id === message.private_stream_id;
        this.pair = { room, self: message as Private };
        const version = BigInt(room.version);
        if (!sameClock) this.clockVersion = -1n;
        if (room.remaining_ms === null) {
            this.deadline = null;
            this.clockVersion = version;
        } else {
            this.setDeadline(version, performance.now() + room.remaining_ms);
            const next = this.nextClock;
            if (next && next.game === room.game_id && next.window === room.window_id && next.stream === message.private_stream_id) {
                this.setDeadline(next.version, next.deadline);
                this.nextClock = undefined;
            }
        }
        if (this.nextClock && this.nextClock.version <= version) this.nextClock = undefined;
        this.sync.publish(this.pair);
        return this.pair;
    }

    private setDeadline(version: bigint, deadline: number) {
        if (version < this.clockVersion) return;
        this.deadline = version === this.clockVersion && this.deadline !== null ? Math.min(this.deadline,deadline) : deadline;
        this.clockVersion = version;
    }

    calibrate(message: Fields) {
        const {room_id,game_id,window_id,private_stream_id,version,remaining_ms} = message;
        if (room_id !== this.roomId || !isId(game_id) || !isId(window_id) || !isId(private_stream_id) || !isId(version) ||
            typeof remaining_ms !== 'number' || !Number.isFinite(remaining_ms) || remaining_ms < 0) return;
        const pair = this.pair, revision = BigInt(version), deadline = performance.now() + remaining_ms;
        if (pair && (private_stream_id !== pair.self.private_stream_id || revision < BigInt(pair.room.version))) return;
        this.sync.announce(pair,message);
        if (pair && game_id === pair.room.game_id && window_id === pair.room.window_id) {
            if (pair.room.remaining_ms !== null) this.setDeadline(revision,deadline);
        } else if (!this.nextClock || revision > this.nextClock.version) {
            // A timing push may precede its paired permissions. Preserve the original local deadline.
            this.nextClock = {game:game_id,window:window_id,stream:private_stream_id,version:revision,deadline};
        }
    }
}

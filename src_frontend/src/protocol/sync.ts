import { compareSeq, isId, type Batch, type Cursor, type Fields, type Pair } from './messages.ts';

/** A read receipt, both streams from the same revision, and that revision's board are all required. */
export class Replay {
    private publicVersion?:string;
    pairedVersion?:bigint;

    receive(batch:Batch) {
        if (batch.stream === 'public') this.publicVersion = batch.version;
        else if (batch.version === this.publicVersion) {
            this.pairedVersion = BigInt(batch.version);
            return this.pairedVersion;
        }
    }

    complete(after:bigint, pair:Pair) {
        return this.pairedVersion !== undefined && this.pairedVersion > after &&
            BigInt(pair.room.version) >= this.pairedVersion;
    }
}

/** Keep replay and window announcements local to a single authenticated feed. */
export class RoomSync {
    waiting = false;
    replay?:Replay;
    private expected = 0n;
    private gapVersion = -1n;
    private replayedThrough = -1n;
    private announced?:{game:string; window?:string; version:bigint};

    resetReplay(waiting:boolean) {
        this.replay = undefined;
        this.waiting = waiting;
        this.gapVersion = this.replayedThrough = -1n;
    }

    // Both streams replay from one revision. A gap arriving after it requires another read.
    get missingEvents() { return this.gapVersion > this.replayedThrough; }

    reportGap(batch:Batch) {
        const version = BigInt(batch.version);
        if (version > this.gapVersion) this.gapVersion = version;
    }

    finishReplay(replay:Replay) {
        this.replayedThrough = replay.pairedVersion!;
        this.waiting = this.missingEvents;
    }

    get windowChanging() { return !!this.announced; }

    needsBoard(pair:Pair) {
        return this.windowChanging || BigInt(pair.room.version) < this.expected;
    }

    expect(version:bigint) {
        if (version > this.expected) this.expected = version;
    }

    announce(pair:Pair | null, message:Fields) {
        const board = pair?.room;
        if (!board || !isId(message.version) || !isId(message.game_id)) return;
        // A page can announce a new game before its window is known. Same-game chat needs no board.
        const window = isId(message.window_id) ? message.window_id : undefined;
        if (message.game_id === board.game_id && (!board.running || !window || window === board.window_id)) return;
        const version = BigInt(message.version);
        const prior = this.announced;
        if (version <= BigInt(board.version) || (prior && (version < prior.version || (version === prior.version && prior.window)))) return;
        this.announced = {game:message.game_id,window,version};
    }

    publish(pair:Pair) {
        // A timing push may precede even the first playable revision of its window.
        const announced = this.announced;
        if (announced && ((pair.room.game_id === announced.game && pair.room.window_id === announced.window) ||
            BigInt(pair.room.version) >= announced.version)) this.announced = undefined;
    }
}

export function caughtUp(pair:Pair, cursor:Cursor) {
    return pair.room.game_id === cursor.game_id && pair.self.private_stream_id === cursor.private_stream_id &&
        compareSeq(cursor.public_seq,pair.room.public_seq) >= 0 && compareSeq(cursor.private_seq,pair.self.private_seq) >= 0;
}

import { Connection, type Progress, type Settings } from './connection.ts';
import { RoomFeed } from './feed.ts';
import { bytes, compareSeq, GameError, isId, localId, object, type Batch, type Credentials, type Cursor, type Registration, type Fields, type Pair, type Reply } from './messages.ts';
import { Recordings, withinRecordingBudget } from '../storage/recordings.ts';

type ClientEvents = {
    change?: () => void;
    message?: (event: Fields) => void;
    identity?: (identity: Credentials | null) => void;
    ended?: (reason: string) => void;
    memoryCursor?: (pair: Pair) => Cursor | undefined;
};
type ReplayDelivery = {publicVersion?: string; bothStreams?: bigint};
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const queries = new Set(['list_rooms', 'room_snapshot', 'sync_events', 'get_template', 'template_catalog']);

async function retryRead<T>(read: () => Promise<T>, retries: number): Promise<T> {
    for (let attempt = 0; ; ++attempt) {
        try { return await read(); }
        catch (error) {
            if (attempt >= retries || !(error instanceof GameError) || !['busy','timeout'].includes(error.code)) throw error;
            await sleep((attempt === 0 ? 500 : 1500) + Math.random() * 80);
        }
    }
}

export class GameClient {
    readonly endpoint: string;
    readonly settings: Settings;
    private readonly events: ClientEvents;
    connection?: Connection;
    credentials: Credentials | null = null;
    feed: RoomFeed | null = null;
    recordings: Recordings | null = null;
    recoveringRoom = false;
    recordingGap = false;
    recoveryError?: GameError;
    private writes: Promise<unknown> = Promise.resolve();
    private repair?: object;
    private repairQueued = false;
    private writeFailures = new Set<string>();
    private initialSync = true;
    private waitingForSync = false;
    private replay?: ReplayDelivery;
    // Replay and settlement require the corresponding revision. Timing updates only identify the next turn.
    private expectedBoardVersion = 0n;
    private announcedWindow?: {game: string; window: string; version: bigint};
    private reads = new Map<string, {work: Promise<Reply>; active: boolean; listeners: Set<Progress>}>();
    private pairListeners = new Set<() => void>();

    constructor(endpoint: string, settings: Settings, events: ClientEvents = {}) {
        this.endpoint = endpoint;
        this.settings = settings;
        this.events = events;
    }

    get historyPending() {
        return this.waitingForSync || this.windowChanging ||
            (this.feed?.pair != null && BigInt(this.feed.pair.room.version) < this.expectedBoardVersion);
    }

    /** A newer window has been announced but its paired permissions have not arrived yet. */
    get windowChanging() { return !!this.announcedWindow; }

    private expectBoard(version: unknown) {
        if (isId(version) && BigInt(version) > this.expectedBoardVersion) this.expectedBoardVersion = BigInt(version);
    }

    private observeWindow(message: Fields) {
        const board = this.feed?.pair?.room;
        if (!board?.running || !isId(message.version) || !isId(message.game_id) || !isId(message.window_id) ||
            (message.game_id === board.game_id && message.window_id === board.window_id)) return;
        const version = BigInt(message.version);
        if (version > BigInt(board.version) && version > (this.announcedWindow?.version ?? 0n))
            this.announcedWindow = {game:message.game_id,window:message.window_id,version};
    }

    async connect(login: string | Registration | Credentials, progress?: Progress) {
        this.disconnect();
        this.recoveryError = undefined;
        const form = typeof login === 'string' ? {display_name:login} : login;
        const registering = !('user_id' in form);
        if (registering && (bytes(form.display_name) < 1 || bytes(form.display_name) > 16)) throw new GameError('invalid_name');
        this.credentials = registering ? null : form;
        const socket: Connection = new Connection(this.endpoint, this.settings, m => this.receive(m), error => {
            if (this.connection !== socket) return;
            this.connection = undefined;
            this.bind(null);
            if (error.code !== 'cancelled') this.events.ended?.(error.code);
        });
        this.connection = socket;
        try {
            await socket.hello;
            const reply = registering ? await socket.send('register', form, progress)
                : await socket.send('reconnect', {user_id: form.user_id, token: form.token}, progress);
            if (this.connection !== socket) throw new GameError('cancelled');
            if (!isId(reply.user_id) || (!registering && reply.user_id !== form.user_id)) throw new GameError('invalid_reply');
            if (registering) {
                if (typeof reply.token !== 'string' || !/^[a-f0-9]{64}$/.test(reply.token)) throw new GameError('invalid_reply');
                this.credentials = {user_id: reply.user_id, token: reply.token, recordingKey: localId(), display_name: form.display_name};
                this.events.identity?.(this.credentials);
            }
            this.recoveringRoom = false;
            this.bind(isId(reply.room_id) ? reply.room_id : null);
        } catch (error) {
            if (this.connection === socket || !this.connection) {
                if (error instanceof GameError && error.code === 'room_closed' && this.recoveringRoom && this.connection === socket) {
                    this.bind(null);
                    return;
                }
                if (error instanceof GameError && error.code === 'invalid_credentials') this.forget();
                socket.close(error instanceof GameError ? error.code : 'disconnected');
            }
            throw error;
        }
    }

    private forget() {
        this.credentials = null;
        this.events.identity?.(null);
    }

    disconnect() {
        this.connection?.close('cancelled');
    }

    private bind(room: string | null) {
        this.recoveringRoom = false;
        this.reads.clear();
        this.repair = undefined;
        this.repairQueued = false;
        this.initialSync = true;
        this.waitingForSync = false;
        this.replay = undefined;
        this.expectedBoardVersion = 0n;
        this.announcedWindow = undefined;
        this.recordingGap = false;
        this.recoveryError = undefined;
        this.feed = room !== null && this.credentials ? new RoomFeed(room, this.credentials.user_id) : null;
        this.recordings = this.feed && this.credentials
            ? new Recordings(this.endpoint, this.credentials.recordingKey, this.credentials.user_id, this.feed.roomId) : null;
        for (const listener of this.pairListeners) listener();
        this.events.change?.();
    }

    async refreshPair(): Promise<Pair> {
        const feed = this.feed;
        if (!feed) throw new GameError('not_member');
        const r = await this.request('room_snapshot');
        if (!isId(r.after_version)) throw new GameError('invalid_reply');
        const after = BigInt(r.after_version);
        return this.waitForPair(feed, pair => BigInt(pair.room.version) > after);
    }

    private waitForPair(feed: RoomFeed, ready: (pair: Pair) => boolean): Promise<Pair> {
        return new Promise((resolve, reject) => {
            const finish = () => {
                if (this.feed !== feed) { cleanup(); reject(new GameError('cancelled')); }
                else if (feed.pair && ready(feed.pair)) { cleanup(); resolve(feed.pair); }
            };
            const cleanup = () => { clearTimeout(timer); this.pairListeners.delete(finish); };
            const timer = setTimeout(() => { cleanup(); reject(new GameError('timeout')); }, this.settings.timeout);
            this.pairListeners.add(finish); finish();
        });
    }

    async history(pair: Pair, recentOnly = false) {
        const archive = this.recordings;
        if (!archive || pair.room.game_id === null) return [];
        try {
            await withinRecordingBudget(this.writes);
            return await archive.history(pair.room.game_id, pair.self.private_stream_id, recentOnly);
        } catch (error) {
            if (this.recordings === archive && this.feed?.pair?.room.game_id === pair.room.game_id &&
                this.feed.pair.self.private_stream_id === pair.self.private_stream_id) {
                this.recordingGap = true;
                this.events.change?.();
            }
            throw error;
        }
    }

    async request(op: string, fields: Fields = {}, progress?: Progress, retries = this.settings.retries): Promise<Reply> {
        const socket = this.connection;
        if (!socket) throw new GameError('disconnected');
        const action = op === 'game_request' && object(fields.data) ? String(fields.data.action) : op;
        const read = queries.has(action);
        const key = JSON.stringify([op, fields, retries]);
        const feed = this.feed;
        const execute = async (track?: Progress) => {
            if (this.connection !== socket || this.feed !== feed) throw new GameError('cancelled');
            const reply = await socket.send(op, fields, track);
            if (this.connection !== socket) throw new GameError('cancelled');
            if (op === 'create_room' || op === 'join_room') {
                if (!isId(reply.room_id)) throw new GameError('invalid_reply');
                this.bind(reply.room_id);
            } else if (op === 'leave_room') this.bind(null);
            else if (op === 'logout') { this.forget(); socket.close('logged_out'); }
            return reply;
        };
        if (!read) return execute(progress);
        const existing = this.reads.get(key);
        if (existing) {
            if (progress) { existing.listeners.add(progress); if (existing.active) progress(true); }
            return existing.work;
        }
        const listeners = new Set<Progress>(progress ? [progress] : []);
        const entry = {active: false, listeners, work: Promise.resolve({} as Reply)};
        entry.work = retryRead(() => execute(active => { entry.active = active; for (const notify of listeners) notify(active); }), retries);
        this.reads.set(key, entry);
        try { return await entry.work; } finally { if (this.reads.get(key) === entry) this.reads.delete(key); }
    }

    private scope(game: string | null, stream: string) {
        return JSON.stringify(['lycan:recording-gap', this.endpoint, this.credentials?.recordingKey, this.feed?.roomId, game, stream]);
    }

    private hasWriteFailure(key: string) {
        if (this.writeFailures.has(key)) return true;
        try { return globalThis.sessionStorage?.getItem(key) === '1'; } catch { return false; }
    }

    private write(feed: RoomFeed, game: string | null, stream: string, work: () => Promise<void>) {
        const key = this.scope(game, stream);
        this.writes = this.writes.then(work).catch(() => {
            this.writeFailures.add(key);
            try { globalThis.sessionStorage?.setItem(key, '1'); } catch { /* Storage may be unavailable alongside IndexedDB. */ }
            if (this.feed === feed && feed.pair?.room.game_id === game && (!stream || feed.pair.self.private_stream_id === stream)) {
                this.recordingGap = true; this.events.change?.();
            }
        });
    }

    async recover(continuousOpening = false) {
        const feed = this.feed;
        const storage = this.recordings;
        if (!feed || !storage) return;
        if (this.repair) { this.repairQueued = true; return; }
        const token = this.repair = {};
        const pair = feed.pair;
        const sameScope = () => this.feed === feed && feed.pair?.room.game_id === pair?.room.game_id &&
            feed.pair?.self.private_stream_id === pair?.self.private_stream_id;
        if (pair?.room.running && !this.waitingForSync) {
            this.waitingForSync = true;
            this.events.change?.();
        }
        try {
            if (pair && pair.room.game_id !== null) {
                const game = pair.room.game_id;
                const stream = pair.self.private_stream_id;
                let cursor = {game_id: game, private_stream_id: stream, public_seq: '0', private_seq: '0'};
                try {
                    await withinRecordingBudget(this.writes);
                    const saved = await storage.checkpoint(game, stream);
                    if (!sameScope()) return;
                    cursor = saved.cursor;
                    if (saved.gap) this.recordingGap = true;
                    // An unnecessary sync can deliver the first live wolf chat as recovered history.
                    // Reconnected clients still sync even when their snapshot and local waters agree.
                    if (continuousOpening && !saved.gap && !this.recordingGap && compareSeq(cursor.public_seq,pair.room.public_seq)>=0 &&
                        compareSeq(cursor.private_seq,pair.self.private_seq)>=0) {
                        this.waitingForSync = false;
                        return;
                    }
                }
                catch {
                    if (!sameScope()) return;
                    cursor = this.events.memoryCursor?.(pair) ?? cursor;
                    this.recordingGap = true;
                }
                await retryRead(async () => {
                    if (!sameScope()) return;
                    const replay: ReplayDelivery = {};
                    this.replay = replay;
                    this.waitingForSync = true;
                    const reply = await this.request('sync_events', {data: cursor}, undefined, 0);
                    if (!sameScope()) return;
                    // The receipt acknowledges the read. Both replay streams and a fresh pair follow separately.
                    if (!isId(reply.after_version)) throw new GameError('invalid_reply');
                    const after = BigInt(reply.after_version);
                    if (this.expectedBoardVersion <= after) this.expectedBoardVersion = after + 1n;
                    await this.waitForPair(feed, p => !sameScope() || (replay.bothStreams !== undefined &&
                        replay.bothStreams > after && BigInt(p.room.version) >= replay.bothStreams));
                    if (sameScope()) this.waitingForSync = false;
                }, this.settings.retries);
            } else await this.request('room_snapshot');
            if (sameScope()) this.recoveryError = undefined;
        } catch (error) {
            // A failed replay must not strand the seat on the preceding window's permissions.
            if (sameScope() && this.replay && feed.pair && (this.announcedWindow || BigInt(feed.pair.room.version) < this.expectedBoardVersion)) {
                await this.refreshPair().catch(() => { /* The version fence still applies to future pushes. */ });
            }
            if (sameScope()) {
                this.waitingForSync = false;
                this.recoveryError = error instanceof GameError ? error : new GameError('recovery_failed');
            }
        } finally {
            if (this.repair === token) {
                this.repair = undefined;
                this.replay = undefined;
                if (this.repairQueued) { this.repairQueued = false; void this.recover(); }
                this.events.change?.();
            }
        }
    }

    private receive(raw: Fields) {
        if (raw.event === 'connection_status') { this.events.message?.(raw); return; }
        if (raw.event === 'authenticated' && raw.room_pending === true && raw.user_id === this.credentials?.user_id) {
            this.recoveringRoom = true; this.events.change?.(); return;
        }
        if (raw.event === 'replaced' || raw.event === 'session_expired') {
            if (raw.event === 'session_expired') this.forget();
            this.connection?.close(raw.event); return;
        }
        const feed = this.feed;
        const storage = this.recordings;
        if (!feed || !storage) return;
        try {
            const m = feed.unpack(raw);
            if (!m) return;
            switch (m.event) {
                case 'room_snapshot':
                case 'private_snapshot': {
                    const previous = feed.pair;
                    const pair = feed.snapshot(m);
                    if (!pair) {
                        if (m.event === 'room_snapshot' && previous?.room.running) {
                            this.observeWindow(m);
                            if (m.running === false) this.expectBoard(m.version);
                            if (this.historyPending) this.events.change?.();
                        }
                        return;
                    }
                    // A newer calibration can precede the first playable pair for its window.
                    const announced = this.announcedWindow;
                    if (announced && ((pair.room.game_id === announced.game && pair.room.window_id === announced.window) ||
                        BigInt(pair.room.version) >= announced.version)) this.announcedWindow = undefined;
                    const newScope = previous?.room.game_id !== pair.room.game_id || previous?.self.private_stream_id !== pair.self.private_stream_id;
                    if (newScope) this.waitingForSync = pair.room.running;
                    const opening = feed.publishSnapshot(previous, pair);
                    if (opening.length) {
                        this.events.change?.();
                        for (const batch of opening) this.events.message?.(batch);
                    }
                    for (const listener of this.pairListeners) listener();
                    if (newScope) {
                        this.recordingGap = this.hasWriteFailure(this.scope(pair.room.game_id, pair.self.private_stream_id))
                            || this.hasWriteFailure(this.scope(pair.room.game_id, ''));
                        this.recoveryError = undefined;
                    }
                    if (!previous || pair.room.window_id !== previous.room.window_id || pair.room.game_id !== previous.room.game_id
                        || pair.room.running !== previous.room.running || pair.self.private_stream_id !== previous.self.private_stream_id
                        || JSON.stringify(previous.self.actions) !== JSON.stringify(pair.self.actions)
                        || JSON.stringify(previous.room.current_game?.candidates) !== JSON.stringify(pair.room.current_game?.candidates)
                        || previous.room.current_game?.bear_roared !== pair.room.current_game?.bear_roared
                        || JSON.stringify(previous.self.current_game?.wolf_attack_votes) !== JSON.stringify(pair.self.current_game?.wolf_attack_votes)) {
                        this.write(feed, pair.room.game_id, pair.self.private_stream_id, () => storage.snapshot(pair));
                    }
                    if (pair.room.game_id !== null && (this.initialSync || newScope)) {
                        this.initialSync = false;
                        const continuousOpening = previous?.self.private_stream_id === pair.self.private_stream_id &&
                            previous.room.game_id !== pair.room.game_id;
                        void this.recover(continuousOpening);
                    }
                    break;
                }
                case 'calibration':
                    if (m.private_stream_id === feed.pair?.self.private_stream_id) this.observeWindow(m);
                    feed.calibrate(m);
                    break;
                case 'sync_batch':
                case 'event_batch': {
                    if (!isId(m.game_id) || !isId(m.version) || !isId(m.water) || !Array.isArray(m.events)
                        || !m.events.every(e => object(e) && isId(e.seq) && typeof e.event === 'string')
                        || !(m.stream === 'public' || (m.stream === 'private' && isId(m.private_stream_id)))) throw new GameError('incomplete_feed');
                    const batch = m as Batch;
                    feed.receiveBatch(batch);
                    const visible = () => this.feed === feed && feed.pair?.room.game_id === batch.game_id
                        && (batch.stream === 'public' || feed.pair.self.private_stream_id === batch.private_stream_id);
                    this.write(feed, batch.game_id, batch.private_stream_id ?? '', async () => {
                        const state = await storage.append(batch);
                        if (!visible()) return;
                        if (state.gap) this.recordingGap = true;
                        if (state.needsSync) void this.recover();
                        this.events.change?.();
                    });
                    if (batch.stream === 'public' || batch.private_stream_id === feed.pair?.self.private_stream_id) this.observeWindow(batch);
                    if (visible()) {
                        if (this.replay && batch.event === 'sync_batch') {
                            if (batch.stream === 'public') this.replay.publicVersion = batch.version;
                            else if (batch.version === this.replay.publicVersion) {
                                this.replay.bothStreams = BigInt(batch.version);
                                this.expectBoard(batch.version);
                                for (const listener of this.pairListeners) listener();
                            }
                        }
                        if (batch.events.some(e => e.event === 'game_ended')) this.expectBoard(batch.version);
                        this.events.message?.(m);
                    }
                    break;
                }
                case 'room_closed':
                case 'member_kicked':
                case 'member_left':
                    this.events.message?.(m);
                    if (m.user_id === this.credentials?.user_id) this.bind(null);
                    break;
                default: this.events.message?.(m);
            }
            this.events.change?.();
        } catch {
            void this.recover();
        }
    }
}

import { Connection, type Progress, type Settings } from './connection.ts';
import { RoomFeed } from './feed.ts';
import { bytes, GameError, isId, localId, object, type Batch, type Credentials, type Registration, type Fields, type Pair, type Reply } from './messages.ts';
import { Recordings } from '../storage/recordings.ts';

type ClientEvents = {
    change?: () => void;
    message?: (event: Fields) => void;
    identity?: (identity: Credentials | null) => void;
    ended?: (reason: string) => void;
};
const sleep = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
const queries = new Set(['list_rooms', 'room_snapshot', 'sync_events', 'get_template', 'template_catalog']);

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
    notice = '';
    private writes: Promise<unknown> = Promise.resolve();
    private repair?: object;
    private repairQueued = false;
    private writeFailures = new Set<string>();
    private initialSync = true;
    private reads = new Map<string, {work: Promise<Reply>; active: boolean; listeners: Set<Progress>}>();
    private pairListeners = new Set<() => void>();

    constructor(endpoint: string, settings: Settings, events: ClientEvents = {}) {
        this.endpoint = endpoint;
        this.settings = settings;
        this.events = events;
    }

    async connect(login: string | Registration | Credentials, progress?: Progress) {
        this.disconnect();
        this.notice = '';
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
        this.recordingGap = false;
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
        return new Promise((resolve, reject) => {
            const finish = () => {
                if (this.feed !== feed) { cleanup(); reject(new GameError('cancelled')); }
                else if (feed.pair && BigInt(feed.pair.room.version) > after) { cleanup(); resolve(feed.pair); }
            };
            const cleanup = () => { clearTimeout(timer); this.pairListeners.delete(finish); };
            const timer = setTimeout(() => { cleanup(); reject(new GameError('timeout')); }, this.settings.timeout);
            this.pairListeners.add(finish); finish();
        });
    }

    async history(pair: Pair, recentOnly = false) {
        const archive = this.recordings;
        if (!archive || pair.room.game_id === null) return [];
        await this.writes;
        return archive.history(pair.room.game_id, pair.self.private_stream_id, recentOnly);
    }

    async request(op: string, fields: Fields = {}, progress?: Progress): Promise<Reply> {
        const socket = this.connection;
        if (!socket) throw new GameError('disconnected');
        const action = op === 'game_request' && object(fields.data) ? String(fields.data.action) : op;
        const read = queries.has(action);
        const key = JSON.stringify([op, fields]);
        const feed = this.feed;
        const execute = async (track?: Progress) => {
            for (let attempt = 0; ; ++attempt) {
                if (this.connection !== socket || this.feed !== feed) throw new GameError('cancelled');
                try {
                    const reply = await socket.send(op, fields, track);
                    if (this.connection !== socket) throw new GameError('cancelled');
                    if (op === 'create_room' || op === 'join_room') {
                        if (!isId(reply.room_id)) throw new GameError('invalid_reply');
                        this.bind(reply.room_id);
                    } else if (op === 'leave_room') this.bind(null);
                    else if (op === 'logout') { this.forget(); socket.close('logged_out'); }
                    return reply;
                } catch (error) {
                    if (!read || attempt >= this.settings.retries || !(error instanceof GameError)
                        || !['busy', 'timeout'].includes(error.code)) throw error;
                    await sleep((attempt === 0 ? 500 : 1500) + Math.random() * 80);
                }
            }
        };
        if (!read) return execute(progress);
        const existing = this.reads.get(key);
        if (existing) {
            if (progress) { existing.listeners.add(progress); if (existing.active) progress(true); }
            return existing.work;
        }
        const listeners = new Set<Progress>(progress ? [progress] : []);
        const entry = {active: false, listeners, work: Promise.resolve({} as Reply)};
        entry.work = execute(active => { entry.active = active; for (const notify of listeners) notify(active); });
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

    async recover() {
        const feed = this.feed;
        const storage = this.recordings;
        if (!feed || !storage) return;
        if (this.repair) { this.repairQueued = true; return; }
        const token = this.repair = {};
        try {
            const pair = feed.pair;
            if (pair && pair.room.game_id !== null) {
                await this.writes;
                const game = pair.room.game_id;
                const stream = pair.self.private_stream_id;
                let cursor = {game_id: game, private_stream_id: stream, public_seq: '0', private_seq: '0'};
                try {
                    const saved = await storage.checkpoint(game, stream);
                    cursor = saved.cursor;
                    if (this.feed === feed && feed.pair?.room.game_id === game && feed.pair.self.private_stream_id === stream && saved.gap) this.recordingGap = true;
                }
                catch { if (this.feed === feed) this.recordingGap = true; }
                if (this.feed !== feed || feed.pair?.room.game_id !== game || feed.pair.self.private_stream_id !== stream) return;
                await this.request('sync_events', {data: cursor});
            } else await this.request('room_snapshot');
            if (this.feed === feed) this.notice = '';
        } catch (error) {
            if (this.feed === feed) this.notice = error instanceof Error ? error.message : 'recovery_failed';
        } finally {
            if (this.repair === token) {
                this.repair = undefined;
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
                    if (!pair) return;
                    for (const listener of this.pairListeners) listener();
                    const newScope = previous?.room.game_id !== pair.room.game_id || previous?.self.private_stream_id !== pair.self.private_stream_id;
                    if (newScope) {
                        this.recordingGap = this.hasWriteFailure(this.scope(pair.room.game_id, pair.self.private_stream_id))
                            || this.hasWriteFailure(this.scope(pair.room.game_id, ''));
                        this.notice = '';
                    }
                    if (!previous || pair.room.window_id !== previous.room.window_id || pair.room.game_id !== previous.room.game_id
                        || pair.room.running !== previous.room.running || pair.self.private_stream_id !== previous.self.private_stream_id
                        || JSON.stringify(previous.self.actions) !== JSON.stringify(pair.self.actions)) {
                        this.write(feed, pair.room.game_id, pair.self.private_stream_id, () => storage.snapshot(pair));
                    }
                    if (pair.room.game_id !== null && (this.initialSync || newScope)) {
                        this.initialSync = false;
                        void this.recover();
                    }
                    break;
                }
                case 'calibration': feed.calibrate(m); break;
                case 'sync_batch':
                case 'event_batch': {
                    if (!isId(m.game_id) || !isId(m.water) || !Array.isArray(m.events)
                        || !m.events.every(e => object(e) && isId(e.seq) && typeof e.event === 'string')
                        || !(m.stream === 'public' || (m.stream === 'private' && isId(m.private_stream_id)))) throw new GameError('incomplete_feed');
                    const batch = m as Batch;
                    const visible = () => this.feed === feed && feed.pair?.room.game_id === batch.game_id
                        && (batch.stream === 'public' || feed.pair.self.private_stream_id === batch.private_stream_id);
                    this.write(feed, batch.game_id, batch.private_stream_id ?? '', async () => {
                        const state = await storage.append(batch);
                        if (!visible()) return;
                        if (state.gap) this.recordingGap = true;
                        if (state.needsSync) void this.recover();
                        this.events.change?.();
                    });
                    if (visible()) this.events.message?.(m);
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

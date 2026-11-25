import { compareSeq, localId, UINT64_MAX, type Batch, type Cursor, type GameEvent, type Pair } from '../protocol/messages.ts';

type Source = [string, string, string, string, string]; // endpoint, registration, user, room, game
type Recording = { source: Source; id: string };
type Water = { seq: string; gap: boolean; version?: string };
export type HistoryEntry = { stream: 'public' | 'private'; event: GameEvent };
export const LIVE_EVENTS_PER_STREAM = 750;

function result<T>(request: IDBRequest<T>): Promise<T> {
    return new Promise((resolve, reject) => {
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(request.error);
    });
}
function completion(tx: IDBTransaction): Promise<void> {
    return new Promise((resolve, reject) => {
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(tx.error ?? new Error('录像事务中止'));
    });
}

// Locate the suffix with keys only, then fetch its payloads in one IndexedDB request.
async function tail(store: IDBObjectStore, range: IDBKeyRange, limit: number): Promise<GameEvent[]> {
    const request = store.openKeyCursor(range, 'prev');
    let cursor = await result(request);
    if (!cursor) return [];
    if (limit > 1) {
        cursor.advance(limit - 1);
        cursor = await result(request);
    }
    const suffix = cursor ? IDBKeyRange.bound(cursor.key, range.upper) : range;
    return result(store.getAll(suffix, limit));
}

let opening: Promise<IDBDatabase> | undefined;
function database() {
    if (!opening) {
        opening = new Promise<IDBDatabase>((resolve, reject) => {
            const open = indexedDB.open('lycan-game-recordings', 1);
            open.onupgradeneeded = () => {
                for (const name of ['recordings', 'events', 'water', 'snapshots']) open.result.createObjectStore(name);
            };
            open.onerror = () => reject(open.error);
            open.onsuccess = () => {
                open.result.onversionchange = () => { open.result.close(); opening = undefined; };
                resolve(open.result);
            };
        }).catch(error => { opening = undefined; throw error; });
    }
    return opening;
}

export class Recordings {
    private readonly origin: [string, string, string, string];
    constructor(endpoint: string, registration: string, userId: string, roomId: string) {
        this.origin = [endpoint, registration, userId, roomId];
    }

    private async transaction<T>(game: string, stores: string[], run: (tx: IDBTransaction, id: string) => Promise<T>) {
        const db = await database();
        const tx = db.transaction(['recordings', ...stores], 'readwrite');
        const done = completion(tx);
        // Observe aborts even when a request rejects before the transaction completes.
        void done.catch(() => {});
        try {
            const records = tx.objectStore('recordings');
            const source: Source = [...this.origin, game];
            let recording = await result<Recording | undefined>(records.get(source));
            if (!recording) {
                recording = {source, id: localId()};
                await result(records.add(recording, source));
            }
            const value = await run(tx, recording.id);
            await done;
            return value;
        } catch (error) {
            try { tx.abort(); } catch { /* Already aborted or complete. */ }
            throw error;
        }
    }

    async append(batch: Batch) {
        const stream = batch.stream === 'public' ? 'public' : 'private/' + batch.private_stream_id;
        return this.transaction(batch.game_id, ['events', 'water'], async (tx, id) => {
            const key = [id, stream];
            const waters = tx.objectStore('water');
            const previous: Water = await result(waters.get(key)) ?? {seq: '0', gap: false};
            if (previous.version && BigInt(batch.version) < BigInt(previous.version)) return {gap: previous.gap, needsSync: false};
            let seq = previous.seq;
            let gap = previous.gap;
            let needsSync = false;
            const events = tx.objectStore('events');
            for (const event of batch.events) {
                const eventKey = [...key, event.seq.padStart(20, '0')];
                const next = ((BigInt(seq) + 1n) & UINT64_MAX).toString();
                if (event.seq !== next && await result(events.getKey(eventKey)) !== undefined) continue;
                if (event.seq !== next) {
                    if (batch.event === 'sync_batch' && batch.truncated) gap = true;
                    else { needsSync = true; break; }
                }
                events.put(event, eventKey);
                seq = event.seq;
            }
            // A fresh authoritative suffix also corrects a cursor ahead of server water.
            if (batch.event === 'sync_batch' && batch.truncated && seq !== batch.water) {
                gap = true;
                seq = batch.water;
            }
            if (seq !== batch.water && !batch.events.length && batch.event === 'event_batch') needsSync = true;
            waters.put({seq, gap, version: batch.version}, key);
            return {gap, needsSync};
        });
    }

    async checkpoint(game: string, stream: string): Promise<{cursor: Cursor; gap: boolean}> {
        return this.transaction(game, ['water'], async (tx, id) => {
            const water = tx.objectStore('water');
            const [pub, priv] = await Promise.all(['public', 'private/' + stream].map(key => result<Water | undefined>(water.get([id, key]))));
            return {cursor: {game_id: game, public_seq: pub?.seq ?? '0', private_stream_id: stream, private_seq: priv?.seq ?? '0'},
                gap: Boolean(pub?.gap || priv?.gap)};
        });
    }

    async snapshots(game: string, stream: string): Promise<Pair[]> {
        return this.transaction(game, ['snapshots'], async (tx, id) => result(tx.objectStore('snapshots').getAll(
            IDBKeyRange.bound([id, stream], [id, stream, []]))));
    }

    async history(game: string, stream: string, recentOnly = false): Promise<HistoryEntry[]> {
        return this.transaction(game, ['events', 'water'], async (tx, id) => {
            const store = tx.objectStore('events');
            const channels = ['public', 'private/' + stream];
            const lists = await Promise.all(channels.map(async channel => {
                const key = (seq: string) => [id, channel, seq.padStart(20, '0')];
                const range = (first: string, last: string) => IDBKeyRange.bound(key(first), key(last));
                if (!recentOnly) return result<GameEvent[]>(store.getAll(range('0', String(UINT64_MAX))));
                const water: Water | undefined = await result(tx.objectStore('water').get([id, channel]));
                if (!water) return [];
                // Serial numbers within the preceding half-cycle are ordered relative to the committed water.
                const oldest = (BigInt(water.seq) - (UINT64_MAX >> 1n)) & UINT64_MAX;
                const wrapped = oldest > BigInt(water.seq);
                const recent = await tail(store, range(wrapped ? '0' : String(oldest), water.seq), LIVE_EVENTS_PER_STREAM);
                if (!wrapped || recent.length === LIVE_EVENTS_PER_STREAM) return recent;
                const prior = await tail(store, range(String(oldest), String(UINT64_MAX)), LIVE_EVENTS_PER_STREAM - recent.length);
                return prior.concat(recent);
            }));
            return lists.flatMap((events, i) => events.sort((a,b)=>compareSeq(a.seq,b.seq))
                .map(event => ({stream: i === 0 ? 'public' as const : 'private' as const, event})));
        });
    }

    async snapshot(pair: Pair) {
        const game = pair.room.game_id;
        if (game === null) return;
        await this.transaction(game, ['snapshots'], async (tx, id) => {
            await result(tx.objectStore('snapshots').put(pair, [id, pair.self.private_stream_id,
                pair.room.window_id ?? '', pair.room.running ? 'running' : 'settled', pair.room.version.padStart(20, '0')]));
        });
    }
}

import { compareSeq, localId, object, UINT64_MAX, type Batch, type Cursor, type GameEvent, type Pair } from '../protocol/messages.ts';
import type { StepRef } from '../protocol/actions.ts';
import { chargeBatch, TOOL_BATCH_LIMIT, type BatchIds } from './batches.ts';

type Source = [string, string, string, string, string]; // endpoint, registration, user, room, game
type Recording = { source: Source; id: string };
type Water = { seq: string; gap: boolean; version?: string };
export type HistoryEntry = { stream: 'public' | 'private'; event: GameEvent; live?: boolean };
export type Note = {id: number; text: string};
export type Notebook = {version: number; notes: Note[]; window?: string; batches?: BatchIds; writes?: number; receipts?: (StepRef & {noteId:number})[]};
export function noteReceipt(book:Notebook, window:string, step:StepRef) {
    return book.window === window ? book.receipts?.find(r => r.batchId === step.batchId && r.index === step.index) : undefined;
}
export const MAX_NOTES = 16;
export const MAX_NOTE_POINTS = 200;
function noteBatches(book: Notebook, window: string): BatchIds {
    if (book.window !== window) return [];
    if (book.batches) return book.batches;
    const receipts = book.receipts?.filter(step => step.batchId) ?? [];
    const legacy: BatchIds = [...new Set(receipts.map(step => step.batchId))];
    const standalone = Math.max(0,(book.writes ?? 0) - receipts.length);
    return legacy.concat(Array(Math.min(standalone,TOOL_BATCH_LIMIT)).fill(null));
}
export function remainingNoteBatches(book: Notebook, window: string) {
    return Math.max(0,TOOL_BATCH_LIMIT - noteBatches(book,window).length);
}
export const emptyNotebook = (): Notebook => ({version:0, notes:[], batches:[]});
export const LIVE_EVENTS_PER_STREAM = 750;
const STORAGE_WAIT_MS = 8000;

export function snapshotEvidence({room,self}: Pair) {
    const board = room.current_game;
    if (!board) return undefined;
    const election = board.phase.startsWith('sheriff_') || board.vote?.kind === 'sheriff';
    const votes = self.current_game?.wolf_attack_votes;
    return {window:board.window_id, phase:board.phase, night:board.night, version:room.version, bearRoared:board.bear_roared,
        candidates:election ? board.candidates : undefined,
        wolfVotes:Array.isArray(votes) ? votes.filter(object).map(({seat,target})=>({seat,target})) : undefined};
}
export type EvidenceFrame = NonNullable<ReturnType<typeof snapshotEvidence>>;

/** Keep changes, including a boundary when a campaign ends. Each list belongs to one private stream. */
export function appendEvidence(frames: EvidenceFrame[], frame: EvidenceFrame | undefined) {
    if (!frame) return;
    const last = frames.at(-1);
    if (!last || last.window !== frame.window || last.bearRoared !== frame.bearRoared ||
        JSON.stringify(last.candidates) !== JSON.stringify(frame.candidates) ||
        JSON.stringify(last.wolfVotes) !== JSON.stringify(frame.wolfVotes)) frames.push(frame);
}

export function campaignEvidence(frames: EvidenceFrame[]) {
    const changes = [];
    let previous: number[] | undefined;
    let signupWindow: string | null = null;
    let previousNight: number | undefined;
    for (const {window,version,phase,night,candidates} of frames) {
        if (!candidates || previousNight !== night) {
            previous = undefined;
            signupWindow = null;
        }
        previousNight = night;
        if (!candidates) continue;
        if (phase === 'sheriff_signup' && signupWindow !== window) {
            signupWindow = window;
            previous = undefined;
        }
        const prior = previous;
        const added = prior && candidates.filter(n => !prior.includes(n));
        const removed = prior?.filter(n => !candidates.includes(n));
        if (!prior || added?.length || removed?.length)
            changes.push({signupWindow, window, version, candidates, added, removed});
        previous = candidates;
    }
    return changes;
}

export class RecordingTimeout extends Error {}

export async function withinRecordingBudget<T>(work: Promise<T>, abort?: () => void): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
        return await Promise.race([work, new Promise<never>((_, reject) => {
            timer = setTimeout(() => {
                reject(new RecordingTimeout('本地录像等待超时'));
                abort?.();
            }, STORAGE_WAIT_MS);
        })]);
    } finally { clearTimeout(timer); }
}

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
async function tail<T = GameEvent>(store: IDBObjectStore, range: IDBKeyRange, limit: number): Promise<T[]> {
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
        const open = indexedDB.open('lycan-game-recordings', 3);
        // Share one native open even when an older tab holds the upgrade indefinitely.
        opening = withinRecordingBudget(new Promise<IDBDatabase>((resolve, reject) => {
            open.onblocked = () => reject(new Error('本地录像库升级受阻'));
            open.onupgradeneeded = () => {
                for (const name of ['recordings', 'events', 'water', 'snapshots','decisions','notebooks'])
                    if (!open.result.objectStoreNames.contains(name)) open.result.createObjectStore(name);
            };
            open.onerror = () => { opening = undefined; reject(open.error); };
            open.onsuccess = () => {
                const db = open.result;
                db.onversionchange = () => { db.close(); opening = undefined; };
                opening = Promise.resolve(db);
                resolve(db);
            };
        }));
    }
    return opening;
}

export class Recordings {
    private readonly origin: [string, string, string, string];
    constructor(endpoint: string, registration: string, userId: string, roomId: string) {
        this.origin = [endpoint, registration, userId, roomId];
        // Page teardown can interrupt an archive write after its game command has already finished.
        const prefix = this.decisionPrefix();
        try {
            for (const storageKey of Object.keys(sessionStorage).filter(k => k.startsWith(prefix))) {
                const {game,stream,key,entry} = JSON.parse(sessionStorage.getItem(storageKey)!);
                if (typeof game === 'string' && typeof stream === 'string' && Array.isArray(key) && key.length === 2 &&
                    Number.isSafeInteger(key[0]) && typeof key[1] === 'string' && object(entry))
                    void this.decision(game,stream,entry,[key[0],key[1]]).catch(() => {});
            }
        } catch { /* Storage may be unavailable while this recording is open. */ }
    }

    private decisionPrefix() { return 'lycan:decision:'+JSON.stringify(this.origin)+':'; }

    private async transaction<T>(game: string, stores: string[], run: (tx: IDBTransaction, id: string) => Promise<T>) {
        const db = await database();
        const tx = db.transaction(['recordings', ...stores], 'readwrite');
        const done = completion(tx);
        // Observe aborts even when a request rejects before the transaction completes.
        void done.catch(() => {});
        const execute = async () => {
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
        };
        const abort = () => {
            try { tx.abort(); } catch { /* Already aborted or complete. */ }
        };
        try { return await withinRecordingBudget(execute(), abort); }
        catch (error) { abort(); throw error; }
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

    /** Combine delivered and archived frames using the original decision's private stream and version. */
    async evidence(pair: Pair, memory: EvidenceFrame[], window?: string) {
        const game = pair.room.game_id;
        if (game === null) return {frames:[],gap:false};
        const stream = pair.self.private_stream_id;
        let gap = false;
        const frames: Pair[] = await this.transaction(game,['snapshots'],async (tx,id) => {
            const key = window ? [id,stream,window,'running'] : [id,stream];
            const upper = window ? [...key,pair.room.version.padStart(20,'0')] : [...key,[]];
            return result(tx.objectStore('snapshots').getAll(IDBKeyRange.bound(key,upper)));
        }).catch(() => { gap = true; return [] as Pair[]; });
        const versions = new Map<string,EvidenceFrame>();
        for (const frame of [...frames.map(snapshotEvidence),...memory]) {
            if (frame && (!window || frame.window === window) && BigInt(frame.version) <= BigInt(pair.room.version))
                versions.set(frame.version,frame);
        }
        const changes: EvidenceFrame[] = [];
        for (const frame of [...versions.values()].sort((a,b)=>BigInt(a.version)<BigInt(b.version)?-1:1))
            appendEvidence(changes,frame);
        return {frames:window ? changes.filter(frame =>
            typeof frame.bearRoared === 'boolean' || frame.wolfVotes || frame.candidates) : changes, gap};
    }

    async windowEvidence(pair: Pair, window: string, memory: EvidenceFrame[] = []) {
        return (await this.evidence(pair,memory,window)).frames;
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

    async decision(game: string, stream: string, entry: Record<string, unknown>, key: [number,string] = [Date.now(),localId()], replace = true) {
        const storageKey = this.decisionPrefix()+key[1];
        let journal: string | undefined;
        if (Array.isArray(entry.steps) && entry.steps.length) {
            try {
                journal = JSON.stringify({game,stream,key,entry});
                sessionStorage.setItem(storageKey,journal);
            } catch { /* The archive transaction can still succeed. */ }
        }
        await this.transaction(game, ['decisions'], async (tx,id) => {
            const store = tx.objectStore('decisions');
            const path = [id,stream,...key];
            // A rehosted note tail knows the step results but not the original prompt or usage.
            // Merge in the transaction so journal replay preserves the same model record too.
            if (replace && entry.kind === 'restored') {
                const original = await result(store.get(path));
                if (original) {
                    const {outcome,steps,priorFailures,failures} = entry;
                    entry = {...original,outcome,steps,priorFailures,failures};
                }
            }
            await result(replace ? store.put(entry,path) : store.add(entry,path));
        });
        try {
            // A late receipt may already have staged a newer revision at this key.
            if (journal && sessionStorage.getItem(storageKey) === journal) sessionStorage.removeItem(storageKey);
        } catch { /* Replaying the same key is idempotent. */ }
        return key;
    }

    async notebook(game: string, stream: string): Promise<Notebook> {
        return this.transaction(game, ['notebooks'], async (tx,id) =>
            await result(tx.objectStore('notebooks').get([id,stream])) ?? emptyNotebook());
    }

    async writeNote(game: string, stream: string, window: string, version: number, text: string, noteId?: number,
        current: () => boolean = () => true, step?:StepRef) {
        if (step && !step.batchId) step = undefined;
        const body = text.trim();
        if (!body || Array.from(body).length > MAX_NOTE_POINTS) throw new Error('笔记须有正文，每条最多 200 个码点');
        return this.transaction(game, ['notebooks'], async (tx,id) => {
            const store = tx.objectStore('notebooks');
            const key = [id,stream];
            const book: Notebook = await result(store.get(key)) ?? emptyNotebook();
            if (step && noteReceipt(book,window,step)) return book;
            if (!current()) throw new Error('行动窗口已变更，笔记未写入');
            if (book.version !== version) throw new Error('笔记版本已更新，请重新核对');
            const batches = noteBatches(book,window);
            if (!chargeBatch(batches,step?.batchId ?? localId())) throw new Error('本窗已用完两批笔记写入');
            if (noteId === undefined) {
                if (book.notes.length >= MAX_NOTES) throw new Error('笔记已满，请更新已有条目');
                book.notes.push({id:book.notes.length + 1, text:body});
            } else {
                const note = book.notes.find(item => item.id === noteId);
                if (!note) throw new Error('笔记编号不存在');
                note.text = body;
            }
            book.version++;
            if (book.window !== window) delete book.receipts;
            if (step) (book.receipts ??= []).push({...step,noteId:noteId ?? book.notes.at(-1)!.id});
            book.window = window;
            book.batches = batches;
            delete book.writes;
            await result(store.put(book,key));
            return book;
        });
    }
}

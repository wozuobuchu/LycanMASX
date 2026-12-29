import { GameClient } from '../protocol/client';
import { deploymentSettings, type Progress } from '../protocol/connection';
import { GameError, isId, type Credentials, type Registration, type Fields, type Pair, type Reply, type Action, type Batch, type Cursor } from '../protocol/messages';
import { ActionQueue, isInvalidated, type LateReceipt, type State } from '../protocol/actions.ts';
import type { HistoryEntry } from '../protocol/history.ts';
import { mergeHistory, advanceCursor } from './history';
import { loginIdentity } from './login';
import { Reconnect } from './reconnect';
import { RoomManagement } from './room-management.svelte';

type DirectoryRoom = {id: string; count: number; seats: number; players: number; watchers: number; state: string; running: boolean; preset: string | null};

type SessionEvents = {
    reset?():void;
    connected?(credentials:Credentials, reconnect:boolean):void;
    stopped?():void;
    roomChanged?(room:string|null):void;
    lobby?():void;
    snapshot?(pair:Pair, previous:Pair|null, changedScope:boolean):void;
    message?(message:Fields):void;
    history?():void;
    action?(state:State):void;
};

/** Each human or hosted seat owns a connection, history and command queue. */
export class GameSession {
    client = $state.raw<GameClient>();
    pair = $state.raw<Pair | null>(null);
    bound = $state<string | null>(null);
    online = $state(false);
    connecting = $state(false);
    retryScheduled = $state(false);
    pendingRoom = $state(false);
    deadline = $state<number | null>(null);
    issue = $state.raw<Error>();
    identityRevision = $state(0);
    identityExpired = $state(false);
    readonly management = new RoomManagement();
    recoveryError = $state.raw<GameError>();
    gap = $state(false);
    sending = $state<Record<string, boolean>>({});
    rooms = $state.raw<DirectoryRoom[]>([]);
    lobbyAction = $state<string|null>(null);
    capacity = $state(16);
    endpoint = $state('');
    displayName = $state('');
    private memberNames = new Map<string,string>();
    history = $state.raw<HistoryEntry[]>([]);
    private readingHistory = $state(false);
    private waitingForBoard = $state(false);
    spectatorChatPending = $state(false);
    historyPending = $derived(this.readingHistory || this.waitingForBoard);
    get awaitingPermissionsOnly() { return !this.readingHistory && this.client?.feed?.pairingSameWindow === true; }
    queue?: ActionQueue;
    deliveryIssue = $state<string>();
    actionStatus = $state.raw<{key:string; state:State; code?:string; sequence?:string; lateReceipt?:LateReceipt} | null>(null);
    private logScope = '';
    private memoryCursor?: Cursor;
    private generation = 0;
    private lastRoom: string | null = null;
    private jobs = new Map<string,{feed:GameClient['feed']}>();
    private readonly profile?: string;
    private readonly reconnect = new Reconnect();
    private readonly events:SessionEvents;

    constructor(events:SessionEvents, profile?:string) {
        this.events = events;
        this.profile = profile;
    }

    reset() {
        ++this.generation;
        this.reconnect.reset();
        this.queue?.suspend();
        this.deliveryIssue = undefined;
        this.client?.disconnect();
        this.client = undefined;
        this.online = this.connecting = this.retryScheduled = this.pendingRoom = false;
        this.pair = null; this.bound = this.lastRoom = null; this.memberNames.clear(); this.rooms = [];
        this.history = []; this.logScope = ''; this.memoryCursor = undefined; this.queue = undefined; this.actionStatus = null;
        this.readingHistory = false; this.waitingForBoard = false;
        this.spectatorChatPending = false;
        this.management.reset();
        this.events.reset?.();
        this.displayName = '';
        this.identityExpired = false;
        this.jobs.clear(); this.lobbyAction = null; this.sending = {}; this.issue = undefined;
        this.gap = false; this.recoveryError = undefined;
    }

    private merge(items:HistoryEntry[]) {
        if (!items.length) return;
        this.history = mergeHistory(this.history,items,id => this.memberName(id));
        this.events.history?.();
    }

    private restoreHistory(client:GameClient, pair:Pair) {
        const feed = client.feed, scope = this.logScope;
        this.readingHistory = true;
        const current = () => this.client === client && this.logScope === scope && client.feed === feed;
        void client.history(pair,true).then(rows => {
            if (current()) this.merge(rows);
        }).catch(() => {}).finally(() => {
            if (current()) this.readingHistory = false;
        });
    }

    private applyFeed(client:GameClient, firstPair:boolean) {
        const room = client.feed?.roomId ?? null;
        if (room === null && client.connection && !client.recoveringRoom) this.events.lobby?.();
        if (room !== this.lastRoom) {
            this.memberNames.clear();
            this.sending = {};
            if (this.online && client.connection) this.events.roomChanged?.(room);
            this.lastRoom = room;
        }
        const previousPair = this.pair;
        const previousMembers = previousPair?.room.members;
        this.bound = room; this.pair = client.feed?.pair ?? null;
        if (this.pair) {
            const pair = this.pair;
            // Notices can follow the snapshot that removed their subject.
            if (pair.room.members !== previousMembers) {
                for (const member of pair.room.members) {
                    this.memberNames.delete(member.user_id);
                    this.memberNames.set(member.user_id, member.name);
                }
                while (this.memberNames.size > 256) this.memberNames.delete(this.memberNames.keys().next().value!);
            }
            const scope = JSON.stringify([client.endpoint,client.credentials?.recordingKey,pair.self.user_id,room,pair.room.game_id,pair.self.private_stream_id]);
            const scopeChanged = scope !== this.logScope;
            if (scopeChanged) {
                this.logScope = scope;
                this.history = [];
                this.memoryCursor = pair.room.game_id === null ? undefined : {game_id:pair.room.game_id,
                    private_stream_id:pair.self.private_stream_id, public_seq:'0', private_seq:'0'};
                this.queue?.releaseOutsideGame(pair);
                this.actionStatus = null;
            }
            if (previousPair !== pair || scopeChanged) this.events.snapshot?.(pair,previousPair,scopeChanged);
            // Each new feed restores its own history even when reconnecting to the same game and stream.
            if (scopeChanged || firstPair) this.restoreHistory(client,pair);
        }
        this.pendingRoom = client.recoveringRoom; this.deadline = client.feed?.deadline ?? null;
        this.waitingForBoard = client.historyPending;
        this.spectatorChatPending = client.feed?.spectatorChatPending ?? false;
        this.gap = client.recordingGap; this.recoveryError = client.recoveryError;
        if (this.online && client.connection && !client.recoveringRoom) this.management.check(room,this.pair);
    }

    private receive(client:GameClient, m:Fields) {
        if (m.event === 'event_batch' || m.event === 'sync_batch') {
            const batch = m as Batch;
            this.merge(batch.events.map(event => ({stream:batch.stream,event,live:batch.event==='event_batch'})));
            const status = advanceCursor(this.memoryCursor,batch);
            if (status === 'gap') client.recordingGap = true;
            if (status === 'recover') client.recoverGap(batch);
            return;
        }
        if (m.event === 'room_closed' || m.event === 'member_kicked' && m.user_id === client.credentials?.user_id)
            this.issue = new GameError(m.event);
        this.events.message?.(m);
    }

    private createQueue(client:GameClient, previous?:ActionQueue) {
        return new ActionQueue(client,(key,state,code,sequence,lateReceipt) => {
            if (this.client !== client) return;
            this.deliveryIssue = this.queue?.communicationIssue;
            if (state !== 'queued') this.sending[key] = state === 'sending';
            const status = this.actionStatus = {key,state,code,sequence,lateReceipt};
            this.events.action?.(state);
            void lateReceipt?.then(receipt => {
                // A late reply settles the old write. A reopened action still needs a new selection.
                if (receipt && this.client === client && this.actionStatus === status && !isInvalidated(state))
                    this.actionStatus = {key,sequence,...receipt};
            });
        }, () => this.history, !!this.profile, this.profile ? () => this.client === client && this.online : undefined,
            previous);
    }

    async login(endpoint: string, name?: Registration | string, retry = false, supplied?: Credentials) {
        // Manual rehosting resets the session too. Preserve the suspended queue until storage checks the login identity.
        const previous = this.profile && name === undefined && endpoint === this.endpoint ? this.queue : undefined;
        if (!retry) this.reset();
        else { this.jobs.clear(); this.lobbyAction = null; this.sending = {}; this.online = false; }
        this.retryScheduled = false;
        const generation = this.generation;
        const identity = loginIdentity(endpoint,this.profile,name,supplied);
        if (!identity) return;
        this.endpoint = endpoint;
        const current = () => generation === this.generation && client === this.client;
        this.connecting = true;
        let pairedFeed: GameClient['feed'] = null;
        const client: GameClient = new GameClient(endpoint, deploymentSettings(), {
            memoryCursor: pair => this.client === client && this.pair?.room.room_id === pair.room.room_id &&
                this.memoryCursor?.game_id === pair.room.game_id && this.memoryCursor?.private_stream_id === pair.self.private_stream_id
                ? this.memoryCursor : undefined,
            identity:value => {
                if (!current()) return;
                identity.save(value);
                this.identityRevision++;
            },
            change:() => {
                if (!current()) return;
                const firstPair = !!client.feed?.pair && pairedFeed !== client.feed;
                pairedFeed = client.feed?.pair ? client.feed : null;
                this.applyFeed(client,firstPair);
            },
            message:m => { if (current()) this.receive(client,m); },
            ended:code => {
                if (!current()) return;
                this.online = this.connecting = false;
                this.queue?.suspend(code);
                this.issue = new GameError(code);
                if (code === 'invalid_credentials' || code === 'session_expired') {
                    this.identityExpired = true;
                    this.management.invalidateIdentity();
                }
                if (code === 'replaced') identity.pause();
                const retryable = ['disconnected','timeout'].includes(code) || this.profile &&
                    (['invalid_frame','invalid_reply'].includes(code) || retry && ['invalid_hello','busy'].includes(code));
                if (!identity.canRetry() || !retryable) {
                    this.events.stopped?.();
                    return;
                }
                const attempt = this.reconnect.schedule(
                    () => { if (current()) void this.login(endpoint,undefined,true); },
                    () => { if (current()) { this.retryScheduled = false; this.events.stopped?.(); } });
                this.retryScheduled = !!attempt;
                if (attempt) this.issue = new GameError('reconnecting',{attempt});
            },
        });
        this.queue?.suspend();
        this.deliveryIssue = undefined;
        this.client = client;
        this.queue = this.createQueue(client,previous);
        try {
            await client.connect(identity.login,active => { if (current()) this.sending.login = active; });
            if (!current()) return;
            if (client.credentials) {
                this.events.connected?.(client.credentials,identity.reconnect());
                if (supplied) { identity.save(client.credentials); this.identityRevision++; }
            }
            this.displayName = client.credentials?.display_name ?? '';
            this.online = true; this.connecting = false; this.issue = undefined;
            this.management.restore(client);
            if (!client.recoveringRoom) this.management.check(this.bound,this.pair);
            this.reconnect.reset();
            this.events.roomChanged?.(this.bound);
            if (this.bound === null) await this.directory();
        } catch (error) {
            if (!current()) return;
            this.connecting = false;
            this.issue ??= failure(error);
        }
    }

    memberName(id: unknown) { return typeof id === 'string' ? this.memberNames.get(id) : undefined; }

    act(action:Action,args:Fields = {}) { return this.queue?.submit(action,args); }

    async perform<T>(key: string, task: (client: GameClient, progress: Progress) => Promise<T>, lobbyAction?: string): Promise<T | undefined> {
        const client = this.client;
        if (!client || !this.online || this.jobs.get(key)?.feed === client.feed) return;
        const job = {feed:client.feed};
        const current = () => this.client === client && this.jobs.get(key) === job && client.feed === job.feed;
        if (lobbyAction) {
            // Selection lives on the connection and survives navigation away from the lobby.
            if (this.bound !== null || this.lobbyAction !== null) return;
            this.lobbyAction = lobbyAction;
        }
        this.issue = undefined; this.jobs.set(key,job);
        try { return await task(client, active => { if (current()) this.sending[key] = active; }); }
        catch (error) { if (current()) this.issue = failure(error); }
        finally {
            if (this.jobs.get(key) === job) {
                this.jobs.delete(key);
                if (lobbyAction) this.lobbyAction = null;
            }
        }
    }

    async roomWrite(client:GameClient, op:string, fields:Fields, progress:Progress, target?:string) {
        if (this.client !== client) throw new GameError('cancelled');
        try {
            return await this.management.send(client,{op,fields,room:this.bound,game:this.pair?.room.game_id ?? null,target},progress);
        } catch (error) {
            // Rebind even if create/join succeeded before its receipt was lost.
            if (this.client === client && error instanceof GameError && error.code === 'timeout') {
                client.disconnect();
                await this.login(client.endpoint,undefined,true);
            }
            throw error;
        }
    }

    command(action: string, data: Fields = {}, key = action) {
        const fields = {data:{...data,action}};
        return this.perform(key, (client, progress) => ['get_template','template_catalog'].includes(action)
            ? client.request('game_request',fields,progress) : this.roomWrite(client,'game_request',fields,progress));
    }
    op(op: string, fields: Fields = {}) {
        return this.perform(op, (client, progress) => this.roomWrite(client,op,fields,progress), op === 'create_room' ? op : undefined);
    }

    private applyDirectory(r: Reply) {
        const ids = r.room_ids, running = r.running;
        const columns = [r.member_counts, r.seated_counts, r.player_counts, r.spectator_counts, r.join_states, r.preset_keys];
        if (!Array.isArray(ids) || !ids.every(isId) || !columns.every(col => Array.isArray(col) && col.length === ids.length)
            || !Array.isArray(running) || running.length !== ids.length || !running.every(value => typeof value === 'boolean')) throw new GameError('invalid_reply');
        const [counts, seats, players, watchers, states, presets] = columns as unknown[][];
        this.capacity = Number(r.capacity);
        if (typeof r.display_name === 'string') this.displayName = r.display_name;
        this.rooms = ids.map((id, i) => ({id, count:Number(counts[i]), seats:Number(seats[i]), players:Number(players[i]),
            watchers:Number(watchers[i]), state:String(states[i]), running:running[i], preset:presets[i] === null ? null : String(presets[i])}));
    }

    async directory(manual = false) {
        const client = this.client;
        if (!this.online || this.bound !== null || !client) return;
        try {
            const r = await client.request('list_rooms', {}, manual ? active => { if (client === this.client) this.sending.directory = active; } : undefined);
            if (this.client === client && this.bound === null) this.applyDirectory(r);
        } catch (error) { if (this.client === client && this.bound === null) this.issue = failure(error); }
    }
    async closeFromLobby(id: string) {
        if (this.bound !== null) return;
        await this.perform('close/' + id, async (client, progress) => {
            const connection = client.connection;
            if (!connection) throw new GameError('disconnected');
            // A failed selection can leave the previous admin target active.
            const selected = await connection.send('switch_room', {room_id:id});
            if (selected.room_id !== id) throw new GameError('invalid_reply');
            if (this.client !== client || client.connection !== connection || this.bound !== null) throw new GameError('cancelled');
            await connection.send('close_room', {}, progress);
        },'close/'+id);
    }

    async join(id: string, current = () => true) {
        await this.perform('join', async (client, progress) => {
            const list = await client.request('list_rooms', {}, progress);
            if (this.client !== client || !this.online || this.bound !== null || !current()) return;
            this.applyDirectory(list);
            if (!this.rooms.some(r => r.id === id && r.state !== 'full')) throw new GameError('room_unavailable');
            await client.request('switch_room', {room_id:id}, progress);
            if (!current()) return;
            await this.roomWrite(client,'join_room',{},progress,id);
        },'join/'+id);
        if (this.bound === null) await this.directory();
    }
}

function failure(error:unknown) {
    return error instanceof Error ? error : new GameError('invalid_reply');
}

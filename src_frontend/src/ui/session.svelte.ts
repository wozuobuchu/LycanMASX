import { GameClient } from '../protocol/client';
import { deploymentSettings, type Progress } from '../protocol/connection';
import { compareSeq, GameError, isId, type Credentials, type Registration, type Fields, type Pair, type Reply } from '../protocol/messages';
import { saveIdentity, storedIdentity } from '../protocol/servers';
import { ActionQueue, isInvalidated, type LateReceipt, type State } from '../protocol/actions.ts';
import { appendEvidence, LIVE_EVENTS_PER_STREAM, snapshotEvidence, type EvidenceFrame, type HistoryEntry } from '../storage/recordings.ts';
import type { Action, Batch, Cursor, Participant } from '../protocol/messages.ts';
import { roomResult, type RoomWrite } from '../protocol/room-result';
import { upgradeSeatMarks } from './seat-marks.svelte';

const errors: Record<string, string> = {
    local_admin_required:'请从本机前端直连或通过 SSH 本地转发注册管理员', invalid_host:'请输入有效的 IP 地址或域名', invalid_port:'端口须为 1–65535 的整数', invalid_name:'昵称须为 1–16 个 UTF-8 字节',
    disconnected:'连接已断开，请检查服务器地址', timeout:'等待回执超时', busy:'服务器繁忙，请稍后重试',
    replaced:'此身份已在另一连接打开', invalid_credentials:'临时身份已失效，请重新注册', session_expired:'身份已过期，请重新注册',
    room_unavailable:'房间已关闭或目录已更新，请重新选房', room_closed:'房间已关闭', room_full:'房间已满，请重新选房',
    invalid_seat:'该座位不可用，请重新选择', seat_occupied:'该席已有人，请重新选择', invalid_template:'房规或配牌无效',
    room_running:'对局正在进行，此操作仅在闲置大厅可用', role_not_in_deck:'当前牌组中没有所锁的身份',
    stale_configuration:'配牌已刷新，请重新选择身份', spectator_forbidden:'此操作需要本人入座',
    unsupported_rule:'此房规不受支持', forbidden:'当前没有此权限', invalid_permission:'当前没有此权限',
    wrong_phase:'阶段已变，请按最新牌面重新选择', invalid_target:'当前目标不可用', deadline_passed:'行动时间已结束',
    stale_window:'行动窗口已变', wrong_game:'对局已变', duplicate_action:'操作已提交，正在核对', invalid_command:'操作参数无效',
    message_too_large:'消息超出服务器限额', not_ready:'开局条件尚未满足', not_member:'当前不在房间内',
    already_in_room:'当前已在房内', cancelled:'操作已取消', logged_out:'身份已注销', invalid_reply:'服务端返回的数据无效',
    unconfirmed:'结果未确认', verification_closed:'已结束核对，请查看当前牌桌后再操作', decision_closed:'此项决策已关闭，可继续其他操作',
    retry_exhausted:'已达到重试上限，请重新选择',invalid_chat:'发言须包含有效内容，且不超过 500 个码点和 2048 字节',
};
export function reason(error: unknown) {
    const code = error instanceof Error ? error.message : String(error);
    if (error instanceof GameError && code === 'invalid_template' && error.detail.reason === 'requires_good_and_wolves')
        return '配牌中至少需要一名好人和一名狼人，请调整角色张数';
    const details = error instanceof GameError ? [error.detail.field, error.detail.reason].filter(Boolean).join(' ') : '';
    return (errors[code] ?? ('操作未完成（' + code + '）')) + (details ? ' ' + details : '');
}
export type DirectoryRoom = {id: string; count: number; seats: number; players: number; watchers: number; state: string; running: boolean; preset: string | null};
type Navigate = (view: 'login' | 'lobby' | 'table') => void;
export class Session {
    client = $state.raw<GameClient>();
    pair = $state.raw<Pair | null>(null);
    bound = $state<string | null>(null);
    online = $state(false);
    connecting = $state(false);
    pendingRoom = $state(false);
    deadline = $state<number | null>(null);
    notice = $state('');
    recoveryError = $state('');
    gap = $state(false);
    sending = $state<Record<string, boolean>>({});
    rooms = $state.raw<DirectoryRoom[]>([]);
    lobbyAction = $state<string|null>(null);
    capacity = $state(16);
    deckResetAt = $state('0');
    endpoint = $state('');
    displayName = $state('');
    messages = $state.raw<Fields[]>([]);
    // Reading progress follows the retained history. Drafts also depend on who can receive them.
    chatRead = $state<Record<string,string>>({});
    chatDrafts = $state<Record<string,{text:string;intentId?:string}>>({});
    private chatRunning?: boolean;
    private roomMessageIndex = 0;
    private memberNames = new Map<string,string>();
    history = $state.raw<HistoryEntry[]>([]);
    evidenceFrames: EvidenceFrame[] = [];
    private readingHistory = $state(false);
    private waitingForBoard = $state(false);
    historyPending = $derived(this.readingHistory || this.waitingForBoard);
    queue?: ActionQueue;
    actionStatus = $state.raw<{key:string; state:State; code?:string; sequence?:string; lateReceipt?:LateReceipt} | null>(null);
    // Chat has its own progress indicator. A failed or unresolved write still needs recovery controls.
    get turnFeedback() {
        const status=this.actionStatus;
        if (!status || status.state==='accepted') return;
        if (/^(game_chat|spectator_chat)(\/|$)/.test(status.key) && ['queued','sending','checking'].includes(status.state)) return;
        return status;
    }
    private logScope = '';
    private memoryCursor?: Cursor;
    private management?: {write:RoomWrite; key:string; verify:boolean};
    managementStatus = $state('');
    closedGame = $state.raw<{room:string; game:string; players:Participant[]} | null>(null);
    private generation = 0;
    private retryTimer?: ReturnType<typeof setTimeout>;
    private attempts = 0;
    private lostAt = 0;
    private lastRoom: string | null = null;
    private navigate: Navigate;
    private jobs = new Set<string>();
    private readonly profile?: string;
    constructor(navigate: Navigate, profile?: string) { this.navigate = navigate; this.profile = profile; }

    private clearChat() {
        this.messages = [];
        this.chatRead = {};
        this.chatDrafts = {};
        this.chatRunning = undefined;
    }

    reset() {
        ++this.generation;
        clearTimeout(this.retryTimer);
        this.client?.disconnect();
        this.client = undefined;
        this.online = this.connecting = this.pendingRoom = false;
        this.pair = null; this.bound = this.lastRoom = null; this.clearChat(); this.memberNames.clear(); this.rooms = [];
        this.history = []; this.evidenceFrames = []; this.logScope = ''; this.memoryCursor = undefined; this.queue = undefined; this.actionStatus = null;
        this.readingHistory = false; this.waitingForBoard = false;
        this.management = undefined; this.managementStatus = '';
        this.closedGame = null; this.deckResetAt = '0';
        this.displayName = '';
        this.jobs.clear(); this.lobbyAction = null; this.sending = {}; this.notice = this.recoveryError = ''; this.gap = false;
        this.lostAt = this.attempts = 0;
    }

    async login(endpoint: string, name?: Registration | string, retry = false, supplied?: Credentials) {
        if (!retry) this.reset();
        else { this.jobs.clear(); this.lobbyAction = null; this.sending = {}; this.online = false; }
        const generation = this.generation;
        const identity = supplied ?? (name === undefined ? storedIdentity(endpoint, this.profile) : null);
        if (!identity && name === undefined) return;
        this.endpoint = endpoint;
        const pausedKey = this.profile ? JSON.stringify(['lycan:bot-paused', endpoint, this.profile]) : 'lycan:paused:' + endpoint;
        if (!this.profile) sessionStorage.setItem('lycan:server', endpoint);
        sessionStorage.removeItem(pausedKey);
        this.connecting = true;
        let pairedFeed: GameClient['feed'] = null;
        const client: GameClient = new GameClient(endpoint, deploymentSettings(), {
            memoryCursor: pair => this.client === client && this.pair?.room.room_id === pair.room.room_id &&
                this.memoryCursor?.game_id === pair.room.game_id && this.memoryCursor?.private_stream_id === pair.self.private_stream_id
                ? this.memoryCursor : undefined,
            identity: value => {
                if (generation === this.generation && (!supplied || value || storedIdentity(endpoint, this.profile)?.token === supplied.token)) saveIdentity(endpoint, value, this.profile);
            },
            change: () => {
                if (generation !== this.generation || this.client !== client) return;
                const room = client.feed?.roomId ?? null;
                // During automatic reconnect there is no board. Keep chat until the new pair
                // identifies the audience or the server confirms that we left the room.
                if (room === null && client.connection && !client.recoveringRoom && this.chatRunning !== undefined) this.clearChat();
                if (room !== this.lastRoom) {
                    this.memberNames.clear();
                    if (this.online && client.connection) this.navigate(room === null ? 'lobby' : 'table');
                    this.lastRoom = room;
                    this.deckResetAt = '0';
                }
                const previousPair = this.pair;
                const previousMembers = previousPair?.room.members;
                this.bound = room; this.pair = client.feed?.pair ?? null;
                const firstPair = this.pair !== null && pairedFeed !== client.feed;
                pairedFeed = this.pair ? client.feed : null;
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
                    const scope = JSON.stringify([endpoint,client.credentials?.recordingKey,pair.self.user_id,room,pair.room.game_id,pair.self.private_stream_id]);
                    const scopeChanged = scope !== this.logScope;
                    if (scopeChanged) {
                        this.logScope = scope; this.clearChat(); this.history = [];
                        this.evidenceFrames = [];
                        this.memoryCursor = pair.room.game_id === null ? undefined : {game_id:pair.room.game_id,
                            private_stream_id:pair.self.private_stream_id, public_seq:'0', private_seq:'0'};
                        if (!this.queue?.hasPending) this.actionStatus = null;
                    } else if (this.chatRunning !== pair.room.running) {
                        // At settlement the public transcript stays, but "main" now sends to the idle room.
                        this.chatDrafts = {};
                    }
                    this.chatRunning = pair.room.running;
                    // A finished warning must not replace the instructions of a later window.
                    if (previousPair && previousPair.room.window_id!==pair.room.window_id && !this.queue?.hasPending &&
                        !this.profile && this.turnFeedback) this.actionStatus=null;
                    if (this.profile && pair !== previousPair) appendEvidence(this.evidenceFrames,snapshotEvidence(pair));
                    // Each new feed restores its own history even when reconnecting to the same game and stream.
                    if (scopeChanged || firstPair) {
                        this.readingHistory = true;
                        const feed = client.feed;
                        const stillReadingThisSeat = () => this.client === client && this.logScope === scope && client.feed === feed;
                        void client.history(pair, true).then(rows => {
                            if (stillReadingThisSeat()) this.merge(rows);
                        }).catch(() => {}).finally(() => {
                            if (stillReadingThisSeat()) this.readingHistory = false;
                        });
                    }
                    if (!this.profile) this.queue?.restore(pair);
                }
                this.pendingRoom = client.recoveringRoom; this.deadline = client.feed?.deadline ?? null;
                this.waitingForBoard = client.historyPending;
                this.gap = client.recordingGap; this.recoveryError = client.notice;
                if (this.online && client.connection) this.checkManagement();
            },
            message: m => {
                if (generation !== this.generation || client !== this.client) return;
                if (m.event === 'deck_reset' && m.room_id === client.feed?.roomId && isId(m.version)) this.deckResetAt = m.version;
                if (m.room_id === this.bound && !this.pair?.room.running &&
                    ['chat','member_joined','member_left','member_kicked','host_changed'].includes(String(m.event))) {
                    const member = this.pair?.room.members.find(p => p.user_id === (m.sender ?? m.user_id));
                    // Capture the seat at delivery, including a spectator's explicit null.
                    const seat = typeof m.seat === 'number' ? m.seat : member?.seat ?? null;
                    this.messages = [...this.messages.slice(-255), {...m, name:m.name ?? this.memberName(m.sender ?? m.user_id), seat, local_index:++this.roomMessageIndex}];
                }
                if (m.event === 'event_batch' || m.event === 'sync_batch') {
                    const batch = m as Batch;
                    this.merge(batch.events.map(event => ({stream:batch.stream,event,live:batch.event==='event_batch'})));
                    const cursor = this.memoryCursor;
                    if (cursor && cursor.game_id === batch.game_id && (batch.stream === 'public' || cursor.private_stream_id === batch.private_stream_id)) {
                        const key = batch.stream === 'public' ? 'public_seq' : 'private_seq';
                        // A replay establishes the authoritative suffix. Live batches only advance a contiguous cut.
                        if (batch.event === 'sync_batch') {
                            cursor[key] = batch.water;
                            if (batch.truncated) client.recordingGap = true;
                        } else {
                            for (const event of batch.events) {
                                if (BigInt(event.seq) === BigInt.asUintN(64,BigInt(cursor[key])+1n)) cursor[key] = event.seq;
                            }
                            if (compareSeq(batch.water,cursor[key]) > 0 && !client.historyPending) void client.recover();
                        }
                    }
                }
                if (m.event === 'room_closed' || m.event === 'member_kicked' && m.user_id === client.credentials?.user_id) {
                    const room = this.pair?.room;
                    const ended = room?.current_game ?? (room?.last_result?.outcome?.reason === 'room_closed' ? room.last_result : null);
                    if (m.event === 'room_closed' && room && ended) {
                        this.closedGame = {room:room.room_id, game:ended.game_id,players:ended.participants};
                    }
                    this.notice = m.event === 'room_closed' ? '房间已关闭，可以重新选房' : '已被移出房间，可以重新选房';
                }
            },
            ended: code => {
                if (generation !== this.generation || client !== this.client) return;
                this.online = false; this.connecting = false;
                this.notice = reason(new GameError(code));
                if (code === 'replaced') sessionStorage.setItem(pausedKey, '1');
                const saved = identityForRetry();
                if (saved && (!supplied || saved.token === supplied.token) && ['disconnected','timeout'].includes(code)) this.scheduleReconnect(generation);
                else this.navigate('login');
            },
        });
        const identityForRetry = () => storedIdentity(endpoint, this.profile);
        this.client = client;
        this.queue = new ActionQueue(client,(key,state,code,sequence,lateReceipt) => {
            if (this.client !== client) return;
            if (state !== 'queued') this.sending[key] = state === 'sending';
            const status = this.actionStatus = {key,state,code,sequence,lateReceipt};
            const chatId = state === 'accepted' && !this.profile && this.queue?.acceptedChatId;
            if (chatId) {
                for (const [channel,draft] of Object.entries(this.chatDrafts)) {
                    if (draft.intentId === chatId) delete this.chatDrafts[channel];
                }
            }
            if (state === 'unknown') this.reconcileChatEcho();
            void lateReceipt?.then(receipt => {
                // A late reply settles the old write. A reopened action still needs a new selection.
                if (receipt && this.client === client && this.actionStatus === status && !isInvalidated(state))
                    this.actionStatus = {key,sequence,...receipt};
            });
        }, () => this.history, !!this.profile);
        try {
            await client.connect(identity ?? name!, active => { if (this.client === client) this.sending.login = active; });
            if (generation !== this.generation || client !== this.client) return;
            if (!this.profile && client.credentials) {
                const reconnect = !!identity && (!supplied || storedIdentity(endpoint)?.recordingKey === supplied.recordingKey);
                upgradeSeatMarks(endpoint,client.credentials,reconnect);
            }
            if (supplied && client.credentials) saveIdentity(endpoint, client.credentials, this.profile);
            const savedName = client.credentials?.display_name;
            if (typeof savedName === 'string') this.displayName = savedName;
            this.online = true; this.connecting = false; this.notice = '';
            const key = this.managementKey(client);
            try {
                const write = JSON.parse(sessionStorage.getItem(key) ?? 'null');
                // Verify a kick saved by an older client against the snapshot after reconnecting.
                if (write?.op === 'force_kick') write.op = 'kick_member';
                if (write && typeof write.op === 'string') this.management = {key,write,verify:true};
            } catch { /* No saved request. */ }
            this.checkManagement();
            this.lostAt = this.attempts = 0;
            this.navigate(this.bound === null ? 'lobby' : 'table');
            if (this.bound === null) await this.directory();
        } catch (error) {
            if (generation !== this.generation || client !== this.client) return;
            this.connecting = false; this.notice = reason(error);
        }
    }

    memberName(id: unknown) { return typeof id === 'string' ? this.memberNames.get(id) : undefined; }

    private merge(items: HistoryEntry[]) {
        if (!items.length) return;
        const streams = {public: new Map<string,HistoryEntry>(), private: new Map<string,HistoryEntry>()};
        for (const row of this.history) streams[row.stream].set(row.event.seq, row);
        for (const item of items) {
            const rows = streams[item.stream];
            const event = item.event;
            const previous = rows.get(event.seq);
            const name = event.name ?? previous?.event.name ?? this.memberName(event.sender ?? event.user_id);
            // Duplicate deliveries retain the original live/recovered classification for AI replies.
            const live = previous ? previous.live : item.live;
            rows.set(event.seq,{...item,live,event:name===undefined ? event : {...event,name}});
        }
        this.history = [streams.public, streams.private].flatMap(rows =>
            [...rows.values()].sort((a,b) => compareSeq(a.event.seq,b.event.seq)).slice(-LIVE_EVENTS_PER_STREAM));
        this.reconcileChatEcho();
    }

    // Reconnection can finish verification before the chat stream has delivered our echo, or vice versa.
    // Use the existing queue's sender, window, channel and sequence checks. Never retry a chat here.
    private reconcileChatEcho() {
        if (!this.profile && this.pair && this.actionStatus?.state === 'unknown') this.queue?.confirmChatEcho(this.pair);
    }

    act(action:Action,args:Fields = {}) { return this.queue?.submit(action,args); }

    private scheduleReconnect(generation: number) {
        this.lostAt ||= Date.now();
        const delay = Math.min(8000, 1000 * 2 ** this.attempts) + Math.random() * 150;
        if (this.attempts >= 7 || Date.now() + delay - this.lostAt >= 60000) { this.navigate('login'); return; }
        this.attempts++;
        this.notice = '连接中断，正在尝试恢复（' + this.attempts + '/7）';
        this.retryTimer = setTimeout(() => {
            if (generation === this.generation && Date.now() - this.lostAt < 60000) void this.login(this.endpoint, undefined, true);
        }, delay);
    }

    async perform<T>(key: string, task: (client: GameClient, progress: Progress) => Promise<T>, lobbyAction?: string): Promise<T | undefined> {
        const client = this.client;
        if (!client || !this.online || this.jobs.has(key)) return;
        if (lobbyAction) {
            // Selection lives on the connection and survives navigation away from the lobby.
            if (this.bound !== null || this.lobbyAction !== null) return;
            this.lobbyAction = lobbyAction;
        }
        this.notice = ''; this.jobs.add(key);
        try { return await task(client, active => { if (this.client === client) this.sending[key] = active; }); }
        catch (error) { if (this.client === client) this.notice = reason(error); }
        finally {
            if (this.client === client) {
                this.jobs.delete(key);
                if (lobbyAction) this.lobbyAction = null;
            }
        }
    }

    private managementKey(client:GameClient) {
        return JSON.stringify(['lycan:room-request',client.endpoint,client.credentials?.recordingKey]);
    }
    private checkManagement() {
        const pending = this.management;
        if (!pending?.verify) return;
        const state = roomResult(pending.write,this.bound,this.pair);
        if (state === 'waiting') return;
        this.managementStatus = state === 'accepted' ? '已核对，房间操作已生效' : '房间操作结果未确认，请查看当前房间后重新选择';
        this.management = undefined;
        try { sessionStorage.removeItem(pending.key); } catch { /* In-memory result remains available. */ }
    }
    async roomWrite(client:GameClient, op:string, fields:Fields, progress:Progress, target?:string) {
        if (this.management) throw new GameError('busy');
        const write:RoomWrite = {op,fields,room:this.bound,game:this.pair?.room.game_id ?? null,target};
        const pending = {key:this.managementKey(client),verify:false,write};
        this.managementStatus = ''; this.management = pending;
        try {
            const reply = await client.request(op,fields,(sending,request) => {
                if (sending) {
                    write.request = request;
                    try { sessionStorage.setItem(pending.key,JSON.stringify(write)); } catch { /* Keep the in-memory record. */ }
                }
                progress(sending);
            });
            try { sessionStorage.removeItem(pending.key); } catch { /* Storage disabled. */ }
            if (this.management === pending) this.management = undefined;
            return reply;
        } catch (error) {
            const code = error instanceof Error ? error.message : '';
            if (['timeout','disconnected','cancelled','replaced'].includes(code)) {
                pending.verify = true;
                if (this.client === client && code === 'timeout') {
                    this.managementStatus = '核对房间操作结果';
                    // Rebind even if create/join succeeded on the server before its receipt was lost.
                    await this.login(client.endpoint);
                }
            } else {
                if (this.management === pending) this.management = undefined;
                try {sessionStorage.removeItem(pending.key);} catch { /* Storage disabled. */ }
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
        } catch (error) { if (this.client === client && this.bound === null) this.notice = reason(error); }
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

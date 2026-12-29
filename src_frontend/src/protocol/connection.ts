import { bytes, GameError, isId, object, UINT64_MAX, type Fields, type Reply, type RequestIdentity } from './messages.ts';

export type Settings = {timeout: number; retries: number};
declare const __GAME_REQUEST_SETTINGS__: Settings;
export const deploymentSettings = () => __GAME_REQUEST_SETTINGS__;
export type Progress = (sending: boolean, request?: RequestIdentity) => void;
type Pending = {op: string; finish: (reply?: Reply, error?: GameError) => void; progress?: Progress};

/** A socket owns its request IDs, timers and push dispatch for its entire lifetime. */
export class Connection {
    readonly socket: WebSocket;
    readonly hello: Promise<Fields>;
    limits = {message: 8192, codepoints: 500, chatBytes: 2048};
    private next = 0n;
    private pending = new Map<string, Pending>();
    private retiredGame = '';
    private retiredReceipts = new Map<string,(reply?:Reply, late?:boolean) => void>();
    private closed = false;
    private connectionId?: string;
    private stopHandshake!: (e: GameError) => void;
    private readonly settings: Settings;

    constructor(url: string, settings: Settings, push: (m: Fields) => void, ended: (e: GameError) => void) {
        this.settings = settings;
        const socket = this.socket = new WebSocket(url);
        this.hello = new Promise((resolve, reject) => {
            const timer = setTimeout(() => this.close('timeout'), settings.timeout);
            this.stopHandshake = e => { clearTimeout(timer); reject(e); };
            socket.onmessage = ({data}) => {
                if (this.closed) return;
                if (typeof data !== 'string' || bytes(data) > this.limits.message) { this.close('invalid_frame'); return; }
                let m: unknown;
                try { m = JSON.parse(data); } catch { this.close('invalid_frame'); return; }
                if (!object(m)) { this.close('invalid_frame'); return; }
                if (this.connectionId === undefined) {
                    if (m.event !== 'hello' || !isId(m.connection_id) ||
                        ![m.max_message_bytes, m.max_chat_codepoints, m.max_chat_bytes].every(v => typeof v === 'number' && Number.isSafeInteger(v) && v > 0)) {
                        this.close('invalid_hello'); return;
                    }
                    this.connectionId = m.connection_id;
                    clearTimeout(timer);
                    this.limits = {message: Math.min(8192, Number(m.max_message_bytes)), codepoints: Math.min(500, Number(m.max_chat_codepoints)),
                        chatBytes: Math.min(2048, Number(m.max_chat_bytes))};
                    resolve(m);
                } else if (typeof m.ok === 'boolean' && isId(m.request_id)) {
                    // Both live and retired requests must see the same error code, including malformed rejections.
                    if (!m.ok && (typeof m.error !== 'string' || !m.error.trim())) m.error = 'invalid_reply';
                    const pending = this.pending.get(m.request_id);
                    if (pending && (m.op === undefined || m.op === pending.op)) pending.finish(m as Reply);
                    if (m.op === undefined || m.op === 'game_request') {
                        this.retiredReceipts.get(m.request_id)?.(m as Reply,!pending);
                        this.retiredReceipts.delete(m.request_id);
                    }
                } else if (typeof m.event === 'string') {
                    if (m.event === 'authenticated' && m.room_pending === true) {
                        for (const p of this.pending.values()) if (p.op === 'reconnect') { p.progress?.(false); p.progress = undefined; }
                    }
                    push(m);
                }
            };
        });
        socket.onerror = () => this.close('disconnected');
        socket.onclose = () => this.close('disconnected');
        this.onEnd = ended;
    }

    private readonly onEnd: (e: GameError) => void;

    /** Register at send time so a reply can still settle the command after its transport timeout. */
    retiredReceipt(request: RequestIdentity, game: string, onLateReply?: (reply: Reply) => void) {
        if (request.connection_id !== this.connectionId || this.pending.get(request.request_id)?.op !== 'game_request') return;
        // Release missing replies when the game or socket changes.
        if (game !== this.retiredGame) {
            this.clearRetiredReceipts();
            this.retiredGame = game;
        }
        return new Promise<Reply | undefined>(resolve => this.retiredReceipts.set(request.request_id,(reply,late) => {
            resolve(reply);
            if (late && reply) onLateReply?.(reply);
        }));
    }

    private clearRetiredReceipts() {
        for (const finish of this.retiredReceipts.values()) finish();
        this.retiredReceipts.clear();
    }

    close(reason = 'cancelled') {
        if (this.closed) return;
        this.closed = true;
        const error = new GameError(reason);
        this.stopHandshake(error);
        for (const p of this.pending.values()) p.finish(undefined, error);
        this.clearRetiredReceipts();
        this.socket.close();
        this.onEnd(error);
    }

    send(op: string, fields: Fields = {}, progress?: Progress): Promise<Reply> {
        const connectionId = this.connectionId;
        if (this.closed || connectionId === undefined) return Promise.reject(new GameError('disconnected'));
        this.next = (this.next + 1n) & UINT64_MAX;
        const id = String(this.next);
        const text = JSON.stringify({...fields, op, request_id: id});
        if (bytes(text) > this.limits.message) return Promise.reject(new GameError('message_too_large'));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => p.finish(undefined, new GameError('timeout')), this.settings.timeout);
            const p: Pending = {op, progress, finish: (reply, error) => {
                this.pending.delete(id);
                clearTimeout(timer);
                p.progress?.(false);
                if (error) reject(error);
                else if (reply?.ok) resolve(reply);
                else reject(new GameError(reply?.error ?? 'invalid_reply', reply));
            }};
            this.pending.set(id, p);
            // Let room writes persist their identity before the frame can leave this tab.
            progress?.(true, {connection_id:connectionId, request_id:id});
            try { this.socket.send(text); } catch { p.finish(undefined, new GameError('disconnected')); }
        });
    }
}

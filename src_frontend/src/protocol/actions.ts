import type { GameClient } from './client.ts';
import type { HistoryEntry } from '../storage/recordings.ts';
import { bytes, compareSeq, isId, localId, object, UINT64_MAX, type Action, type Fields, type Pair } from './messages.ts';

export type State = 'queued' | 'sending' | 'checking' | 'accepted' | 'speech_ended' | 'failed' | 'unknown';
export type Update = (key: string, state: State, code?: string) => void;
type Intent = {id:string; key:string; action:Action; args:Fields; room:string; game:string|null; window:string|undefined; running:boolean;
    stream:string; sequence?:string; before:string|null; water?:string; attempts:number; result?:State};
export const actionKey = (a: Action) => [a.action,a.skill_instance_id,a.decision_id,a.channel].filter(v => v !== undefined).join('/');
function validSeats(value: unknown, seats: (number | null)[] = [], min = 0, max = 0) {
    return Array.isArray(value) && value.length >= min && value.length <= max && new Set(value).size === value.length
        && value.every(seat => typeof seat === 'number' && seats.includes(seat));
}
export function allowed(pair: Pair, a: Action, args: Fields) {
    const live = pair.self.actions.find(item => actionKey(item) === actionKey(a));
    if (!live) return false;
    switch (a.action) {
        case 'sheriff_candidacy': return typeof args.standing === 'boolean' && live.standing?.includes(args.standing);
        case 'vote': return (args.target === null || typeof args.target === 'number') && live.candidates?.includes(args.target);
        case 'decision':
            if (typeof args.choice !== 'string' || !live.choices?.includes(args.choice)) return false;
            if (args.choice === 'reject') return validSeats(args.targets);
            return validSeats(args.targets, live.candidates, live.min_targets, live.max_targets);
        case 'use_skill':
            return validSeats(args.targets, live.candidates, live.min_targets, live.max_targets)
                && (!live.selected_skills || live.selected_skills.includes(String(args.selected_skill)))
                && (!live.helper_count || validSeats(args.helpers, live.helpers, live.helper_count, live.helper_count));
        case 'spectator_chat': case 'game_chat': return pair.self.chat[a.channel ?? 'spectator'] === 'write';
        default: return true;
    }
}
export function chatText(text: unknown, maxPoints = 500, maxBytes = 2048) {
    return typeof text === 'string' && /[^ \t\n\r]/.test(text) && !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)
        && [...text].length <= maxPoints && bytes(text) <= maxBytes;
}
function sameWindow(intent: Intent, pair: Pair) {
    return intent.room === pair.room.room_id && intent.game === pair.room.game_id && intent.window === pair.room.window_id
        && intent.stream === pair.self.private_stream_id && intent.running === pair.room.running;
}
function matchesSubmission(intent: Intent, row: Fields) {
    if (row.action !== intent.action.action) return false;
    if (intent.action.skill_instance_id && row.skill_instance_id !== intent.action.skill_instance_id) return false;
    if (intent.action.decision_id && row.decision_id !== intent.action.decision_id) return false;
    return Object.entries(intent.args).every(([key,value]) =>
        (key === 'targets' && row.action === 'decision' && !(key in row) && Array.isArray(value) && value.length === 0)
        || JSON.stringify(row[key]) === JSON.stringify(value));
}

function matchesChat(intent: Intent, pair: Pair, rows: HistoryEntry[]) {
    const stream = intent.action.channel === 'game' ? 'public' : 'private';
    const water = intent.water;
    return water !== undefined && rows.some(row => {
        const event = row.event;
        return row.stream === stream && event.event === 'chat' && event.sender === pair.self.user_id &&
            event.window_id === intent.window && event.text === intent.args.text && event.channel === intent.action.channel &&
            event.decision_id === intent.action.decision_id && compareSeq(event.seq,water) > 0;
    });
}

/** One queue per game identity. Receipts finish the animation; snapshots reconcile lost receipts. */
export class ActionQueue {
    private client: GameClient;
    private update: Update;
    private tail = Promise.resolve();
    private sequenceGame = '';
    private sequence = -1n;
    private pending?: Intent;
    private restoring = false;
    private held = new Set<string>();
    private storageKey = '';
    private readonly history: () => HistoryEntry[];
    private checkedVersion?: string;
    constructor(client: GameClient, update: Update, history: () => HistoryEntry[] = () => []) {
        this.client = client; this.update = update; this.history = history;
    }
    get hasPending() { return this.pending !== undefined; }
    private remember(intent?: Intent) {
        const previous = this.pending;
        if (previous?.id !== intent?.id) this.checkedVersion = undefined;
        this.pending = intent;
        try {
            if (intent) sessionStorage.setItem(this.storageKey, JSON.stringify(intent));
            else if (!previous || JSON.parse(sessionStorage.getItem(this.storageKey) ?? 'null')?.id === previous.id) sessionStorage.removeItem(this.storageKey);
        } catch { /* The in-memory queue remains usable with storage disabled. */ }
    }
    restore(pair: Pair) {
        const credentials = this.client.credentials;
        if (!credentials) return;
        const key = JSON.stringify(['lycan:pending',this.client.endpoint,credentials.recordingKey,credentials.user_id]);
        if (key === this.storageKey) return;
        this.storageKey = key;
        try {
            const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
            if (!object(saved) || !object(saved.action) || !object(saved.args) || typeof saved.id !== 'string' || typeof saved.key !== 'string'
                || !isId(saved.room) || !isId(saved.stream) || (saved.sequence !== undefined && !isId(saved.sequence))
                || !Number.isSafeInteger(saved.attempts) || Number(saved.attempts) < 0) { this.remember(); return; }
            this.pending = saved as Intent;
            this.restoring = true;
            const intent = this.pending;
            this.tail = this.check(intent,pair).catch(() => this.finish(intent,'unknown','unconfirmed')).finally(() => this.endVerification());
        } catch { this.remember(); }
    }

    submit(action: Action, args: Fields) {
        const pair = this.client.feed?.pair;
        const key = actionKey(action);
        if (!pair) return;
        this.restore(pair);
        const chat = action.action === 'game_chat' || action.action === 'spectator_chat';
        const ticket = chat ? JSON.stringify([key,args.text]) : key;
        if (this.held.has(ticket) || this.restoring) return;
        if (this.pending && !this.held.size) { this.update(this.pending.key,'unknown','unconfirmed'); return; }
        this.held.add(ticket);
        const intent: Intent = {id:localId(),key, action, args, room:pair.room.room_id, game:pair.room.game_id, window:pair.room.window_id,running:pair.room.running,
            stream:pair.self.private_stream_id, before:null, attempts:0};
        this.update(key,'queued');
        const work = this.tail.then(async () => {
            if (this.pending) { this.update(this.pending.key,'unknown','unconfirmed'); return false; }
            await this.send(intent);
            return intent.result === 'accepted';
        }).catch(e => {
            this.update(key,'failed', e instanceof Error ? e.message : 'invalid_command');
            return false;
        }).finally(() => this.held.delete(ticket));
        this.tail = work.then(() => {});
        return work;
    }

    private async send(intent: Intent): Promise<void> {
        const {client} = this;
        const pair = client.feed?.pair;
        if (!pair || !sameWindow(intent,pair) || !allowed(pair,intent.action,intent.args)) { this.finish(intent,'failed','wrong_phase'); return; }
        const a = intent.action;
        if (a.action !== 'spectator_chat' && client.feed?.deadline != null && performance.now() >= client.feed.deadline) {
            this.finish(intent,'failed','deadline_passed'); return;
        }
        const data: Fields = {...intent.args, action:a.action};
        if (a.action === 'game_chat' || a.action === 'spectator_chat') {
            if (!chatText(data.text,client.connection?.limits.codepoints,client.connection?.limits.chatBytes)) {
                this.finish(intent,'failed','invalid_chat'); return;
            }
            if (a.action === 'game_chat' && intent.water === undefined) {
                const stream = a.channel === 'game' ? 'public' : 'private';
                const paired = stream === 'public' ? pair.room.public_seq : pair.self.private_seq;
                const delivered = this.history().filter(row => row.stream === stream).at(-1)?.event.seq;
                intent.water = delivered && compareSeq(delivered,paired)>0 ? delivered : paired;
            }
        }
        if (a.action === 'use_skill') data.skill_instance_id = a.skill_instance_id;
        if (a.decision_id !== undefined) data.decision_id = a.decision_id;
        if (a.action !== 'spectator_chat') {
            if (!pair.self.current_game || !isId(intent.game) || !isId(intent.window)) { this.finish(intent,'failed','wrong_game'); return; }
            const gameKey = JSON.stringify([intent.room,intent.game,intent.stream]);
            if (this.sequenceGame !== gameKey) { this.sequenceGame = gameKey; this.sequence = -1n; }
            const previous = pair.self.current_game.last_sequence;
            if (previous !== null && BigInt(previous) > this.sequence) this.sequence = BigInt(previous);
            if (!intent.sequence) {
                if (this.sequence === UINT64_MAX) { this.finish(intent,'failed','resource_exhausted'); return; }
                intent.sequence = String(++this.sequence);
                intent.before = previous;
            }
            if (BigInt(intent.sequence) > this.sequence) this.sequence = BigInt(intent.sequence);
            Object.assign(data, {game_id:intent.game,window_id:intent.window,sequence:intent.sequence});
        }
        this.remember(intent);
        try {
            await client.request('game_request',{data}, active => this.update(intent.key,active ? 'sending' : 'checking'));
            this.finish(intent,'accepted');
        } catch (e) {
            const code = e instanceof Error ? e.message : 'invalid_command';
            if (['disconnected','cancelled','replaced'].includes(code)) { this.update(intent.key,'checking'); return; }
            if (!['timeout','duplicate_action','busy'].includes(code) || (code === 'busy' && a.action === 'spectator_chat')) {
                this.finish(intent,'failed',code);
                if (['stale_window','deadline_passed','wrong_phase','invalid_target','skill_unavailable','ambiguous_skill','not_allowed'].includes(code)) {
                    void client.refreshPair().catch(() => { /* Incoming snapshots also update available actions. */ });
                }
                return;
            }
            this.update(intent.key,'checking');
            try { await this.check(intent, await client.refreshPair()); }
            catch { this.finish(intent,'unknown','unconfirmed'); }
        }
    }
    private finish(intent:Intent, state:State, code?:string) {
        intent.result = state;
        if (state === 'unknown') this.remember(intent);
        else this.remember();
        this.update(intent.key,state,code);
    }

    dismiss(code = 'verification_closed') {
        if (this.pending && !this.restoring && !this.held.size) {
            const key = this.pending.key;
            this.remember();
            this.update(key,'unknown',code);
        }
    }

    /** Release an inconclusive write once its original window can no longer accept it. */
    releaseExpired(pair: Pair) {
        if (this.pending?.result === 'unknown' && !sameWindow(this.pending,pair)) this.dismiss();
    }

    /** Resolve a lost receipt from later authoritative evidence without repeating the write. */
    reconcileObserved(pair: Pair) {
        const intent = this.pending;
        if (intent?.result !== 'unknown' || this.restoring || this.held.size || !sameWindow(intent,pair) || !intent.sequence) return;
        const hand = pair.self.current_game;
        if (!hand) return;
        const consumed = hand.last_sequence !== null && BigInt(hand.last_sequence) >= BigInt(intent.sequence);
        const confirmed = intent.action.action === 'game_chat' ? matchesChat(intent,pair,this.history())
            : consumed && hand.submitted.some(row => matchesSubmission(intent,row));
        if (confirmed) {
            this.finish(intent,'accepted');
            return true;
        }
        // Some decisions publish no submitted targets. A retired ID cannot accept another answer.
        if (consumed && intent.action.action === 'decision' && !pair.self.actions.some(a => actionKey(a) === intent.key)) {
            this.dismiss('decision_closed');
            return;
        }
        if (!consumed && hand.last_sequence === intent.before && intent.attempts < this.client.settings.retries &&
            pair.room.version !== this.checkedVersion) {
            this.checkedVersion = pair.room.version;
            void this.verify();
        }
    }

    private async check(intent:Intent, pair:Pair): Promise<void> {
        if (intent.room !== pair.room.room_id || intent.game !== pair.room.game_id || intent.stream !== pair.self.private_stream_id) {
            this.finish(intent,'failed','stale_window'); return;
        }
        const hand = pair.self.current_game ?? pair.self.last_result;
        const last = hand?.last_sequence ?? null;
        const consumed = intent.sequence !== undefined && last !== null && BigInt(last) >= BigInt(intent.sequence);
        if (intent.action.action === 'spectator_chat') {
            // Observer messages have no command sequence. Identical text cannot identify the send.
            this.finish(intent,'unknown','unconfirmed'); return;
        }
        // The event stream can deliver our echo before the paired board advances its command sequence.
        if (intent.action.action === 'game_chat' && matchesChat(intent,pair,this.history())) {
            this.finish(intent,'accepted'); return;
        }
        if (consumed) {
            if (intent.action.action === 'game_chat') {
                try {
                    await this.client.recover();
                    await this.client.refreshPair();
                    const rows = await this.client.history(pair, true);
                    const delivered = matchesChat(intent,pair,rows);
                    this.finish(intent, delivered ? 'accepted' : 'unknown', delivered ? undefined : 'unconfirmed');
                } catch { this.finish(intent,'unknown','unconfirmed'); }
                return;
            }
            // Another device can consume the same sequence with different choices.
            if (sameWindow(intent,pair) && hand?.submitted?.some(row => matchesSubmission(intent,row))) {
                this.finish(intent,'accepted'); return;
            }
            if (intent.action.action === 'end_speech' && !sameWindow(intent,pair)) {
                this.finish(intent,'speech_ended'); return;
            }
            this.finish(intent,'unknown','unconfirmed'); return;
        }
        if (!sameWindow(intent,pair) || !pair.room.running) {
            this.finish(intent,'failed','stale_window'); return;
        }
        if (!allowed(pair,intent.action,intent.args)) { this.finish(intent,'failed','wrong_phase'); return; }
        if (!intent.sequence || last !== intent.before) { this.finish(intent,'unknown','unconfirmed'); return; }
        if (intent.attempts >= this.client.settings.retries) { this.finish(intent,'failed','retry_exhausted'); return; }
        intent.attempts++; this.remember(intent);
        await this.send(intent);
    }
    async verify() {
        if (!this.pending || this.restoring || this.held.size) return;
        this.restoring = true;
        this.update(this.pending.key,'checking');
        try { await this.check(this.pending,await this.client.refreshPair()); }
        catch { if (this.pending) this.finish(this.pending,'unknown','unconfirmed'); }
        finally { this.endVerification(); }
    }

    private endVerification() {
        this.restoring = false;
        if (this.pending?.result === 'unknown') this.update(this.pending.key,'unknown','unconfirmed');
    }
}

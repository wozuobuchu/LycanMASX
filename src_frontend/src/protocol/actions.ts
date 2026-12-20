import type { GameClient } from './client.ts';
import { speechSkills } from '../data/catalog.ts';
import type { HistoryEntry } from '../storage/recordings.ts';
import { bytes, compareSeq, GameError, isId, localId, object, UINT64_MAX, type Action, type Fields, type Hand, type Pair, type Reply, type RequestIdentity } from './messages.ts';

export type State = 'queued' | 'sending' | 'checking' | 'accepted' | 'signup_closed' | 'speech_ended' | 'skill_reopened' | 'vote_reopened' | 'action_invalidated' | 'failed' | 'unknown';
export function isInvalidated(state: State | undefined) {
    return state === 'skill_reopened' || state === 'vote_reopened' || state === 'action_invalidated';
}
type CommandReceipt = {state:'accepted'} | {state:'failed'; code:string};
export type LateReceipt = Promise<CommandReceipt | undefined>;
export type StepRef = {batchId:string; index:number};
export type ProtocolCheck = {window?:string; version:string; lastSequence:string|null};
export function sameStep(a: StepRef | undefined, b: StepRef | undefined) {
    return !!a && !!b && a.batchId === b.batchId && a.index === b.index;
}
export type Update = (key: string, state: State, code?: string, sequence?: string, lateReceipt?: LateReceipt) => void;
type Intent = {id:string; key:string; action:Action; args:Fields; room:string; game:string|null; window:string|undefined; running:boolean;
    stream:string; sequence?:string; before:string|null; sentVersion?:string; water?:string; echoCount?:number; knowledgeBefore?:number; attempts:number; result?:State;
    step?:StepRef; independentHandoff?:boolean; code?:string; closed?:boolean; verified?:CommandReceipt; protocolCheck?:ProtocolCheck};
type ReceiptState = Exclude<State,'queued'|'sending'|'checking'>;
export const actionKey = (a: Action) => [a.action,a.skill_instance_id,a.decision_id,a.channel].filter(v => v !== undefined).join('/');
export const canInterruptSpeech = (a: Action) => a.action === 'use_skill' && speechSkills.has(a.skill ?? '');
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
function sameGame(intent: Intent, pair: Pair) {
    return intent.room === pair.room.room_id && intent.game === pair.room.game_id && intent.stream === pair.self.private_stream_id;
}
function sameWindow(intent: Intent, pair: Pair) {
    return sameGame(intent,pair) && intent.window === pair.room.window_id && intent.running === pair.room.running;
}
function recordCheck(intent:Intent, pair:Pair) {
    if (intent.step) intent.protocolCheck = {window:pair.room.window_id,version:pair.room.version,
        lastSequence:(pair.self.current_game ?? pair.self.last_result)?.last_sequence ?? null};
}
function sequenceUnused(intent: Intent, last: string | null) {
    // An earlier acknowledged write may reach the board after this intent was sent.
    if (intent.sequence === undefined) return false;
    if (last === null) return intent.before === null;
    const seen = BigInt(last);
    return seen < BigInt(intent.sequence) && (intent.before === null || seen >= BigInt(intent.before));
}
function matchesSelection(intent: Intent, row: Fields) {
    if (intent.action.skill_instance_id && row.skill_instance_id !== intent.action.skill_instance_id) return false;
    if (intent.action.decision_id && row.decision_id !== intent.action.decision_id) return false;
    return Object.entries(intent.args).every(([key,value]) =>
        (key === 'targets' && row.action === 'decision' && !(key in row) && Array.isArray(value) && value.length === 0)
        || JSON.stringify(row[key]) === JSON.stringify(value));
}

function observedAction(intent: Intent, pair: Pair, hand: Hand, consumed: boolean): ReceiptState | undefined {
    // Only outstanding voters are offered a ballot. A departed target can no longer satisfy it,
    // even when the board has yet to consume the old sequence or its receipt is still in flight.
    if (intent.action.action === 'vote' && typeof intent.args.target === 'number') {
        const candidates = pair.self.actions.find(a => a.action === 'vote')?.candidates;
        if (candidates?.length && !candidates.includes(intent.args.target) && !hand.submitted.some(row => row.action === 'vote'))
            return 'vote_reopened';
    }
    // A lost write never advances last_sequence. Only a newer board can retire an unused sequence.
    const unusedOnNewBoard = !consumed && isId(intent.sentVersion) && BigInt(pair.room.version) > BigInt(intent.sentVersion) &&
        sequenceUnused(intent,hand.last_sequence);
    if (intent.action.action === 'use_skill' && pair.room.current_game?.phase === 'night_actions' &&
        (consumed || unusedOnNewBoard) && !allowed(pair,intent.action,intent.args) &&
        !hand.submitted.some(row => row.action === 'use_skill' && row.skill_instance_id === intent.action.skill_instance_id))
        return 'skill_reopened';
    // Losing one private channel or invitation must not hold up independent actions in this window.
    if (unusedOnNewBoard && !allowed(pair,intent.action,intent.args)) {
        if (intent.action.action === 'game_chat' && intent.action.channel !== 'game') return 'action_invalidated';
        if (intent.action.action === 'decision' && !hand.submitted.some(row =>
            row.action === 'decision' && row.decision_id === intent.action.decision_id)) return 'action_invalidated';
    }
    if (!consumed || intent.action.action === 'game_chat') return;
    if (hand.submitted?.some(row => row.action === intent.action.action && matchesSelection(intent,row))) return 'accepted';
    // Daytime interrupts publish the original selection in the seat's append-only knowledge log.
    const before = intent.knowledgeBefore;
    if (!canInterruptSpeech(intent.action) || before === undefined || !Number.isSafeInteger(before) || before < 0) return;
    if (hand.knowledge?.some((row,index) => index >= before &&
        row.kind === 'skill_choice' && row.window_id === intent.window && row.skill === intent.action.skill &&
        matchesSelection(intent,row))) return 'accepted';
}

function rejection(code?: string): CommandReceipt | undefined {
    if (!code || ['timeout','duplicate_action'].includes(code)) return;
    return {state:'failed',code};
}

async function combineReceipts(earlier: LateReceipt, latest: LateReceipt): LateReceipt {
    const first = await Promise.race([earlier,latest]);
    if (first?.state === 'accepted') return first;
    const [a,b] = await Promise.all([earlier,latest]);
    if (a?.state === 'accepted') return a;
    if (b?.state === 'accepted') return b;
    // Only explicit rejections from every send prove that the command failed.
    return a && b;
}

function matchesChat(intent: Intent, pair: Pair, rows: HistoryEntry[]) {
    const stream = intent.action.channel === 'game' ? 'public' : 'private';
    const water = intent.water;
    if (water === undefined) return false;
    const matches = new Set<string>();
    for (const row of rows) {
        const event = row.event;
        if (row.stream === stream && event.event === 'chat' && event.sender === pair.self.user_id &&
            event.window_id === intent.window && event.text === intent.args.text && event.channel === intent.action.channel &&
            event.decision_id === intent.action.decision_id && compareSeq(event.seq,water) > 0) {
            matches.add(event.seq);
            if (matches.size >= (intent.echoCount ?? 1)) return true;
        }
    }
    return false;
}

/** One queue per game identity. Receipts finish the animation; snapshots reconcile lost receipts. */
export class ActionQueue {
    private client: GameClient;
    private update: Update;
    private tail = Promise.resolve();
    private sequenceGame = '';
    private sequence = -1n;
    private pending?: Intent;
    private settlePending?: (state: ReceiptState, code?: string) => void;
    private wireReceipt?: Promise<Reply>;
    private receipts = new WeakMap<Intent,LateReceipt>();
    private missingReplies = new WeakMap<Intent,Set<number>>();
    private awaitingFinalReceipt?: Intent;
    private speechGrace?: {started:number; timer:ReturnType<typeof setTimeout>};
    private lastAccepted?: Intent;
    private reopenedAction?: Intent;
    private detachedWrite?: {intent:Intent; code?:string; lateReceipt?:LateReceipt};
    private lastTracked?: Intent;
    private readonly unobservedChats = new Map<string,Intent>();
    private restoring = false;
    private held = new Set<string>();
    private storageKey = '';
    private readonly history: () => HistoryEntry[];
    private readonly hosted: boolean;
    private checkedVersion?: string;
    constructor(client: GameClient, update: Update, history: () => HistoryEntry[] = () => [], hosted = false) {
        this.client = client; this.update = update; this.history = history; this.hosted = hosted;
    }
    get hasPending() { return this.pending !== undefined; }
    get pendingState() { return this.pending?.result; }
    private receipt(intent: Intent) {
        const provisional = intent.result === 'unknown' || intent.result === 'speech_ended' || isInvalidated(intent.result);
        return {id:intent.id,step:intent.step,window:intent.window,action:intent.action,args:intent.args,sequence:intent.sequence,
            protocolCheck:intent.protocolCheck && {...intent.protocolCheck,replays:intent.attempts},
            state:intent.result,code:intent.code,lateReceipt:provisional ? this.receipts.get(intent) : undefined};
    }
    receiptFor(step: StepRef) {
        const intent = sameStep(this.pending?.step,step) ? this.pending : this.lastTracked;
        return intent && sameStep(intent.step,step) ? this.receipt(intent) : undefined;
    }
    /** Include acknowledgements from a restored write before its matching snapshot arrives. */
    acceptedInWindow(pair: Pair, key: string) {
        return this.lastAccepted?.key === key && sameWindow(this.lastAccepted,pair);
    }
    /** Match a confirmed chat to its original draft even if a new connection restored the write. */
    get acceptedChatId() {
        const intent = this.lastAccepted;
        if (intent?.action.action === 'game_chat' || intent?.action.action === 'spectator_chat') return intent.id;
    }
    /** Let a hosted seat reconsider an invalidated selection once, including after a restore. */
    takeReopenedAction(pair: Pair) {
        const intent = this.reopenedAction;
        this.reopenedAction = undefined;
        return !!intent && sameWindow(intent,pair);
    }
    /** Deliver the settled step once, including its original window for replay feedback. */
    takeRestoredWrite(pair: Pair) {
        const write = this.detachedWrite;
        if (!write || this.pending === write.intent) return;
        this.detachedWrite = undefined;
        if (sameGame(write.intent,pair) && write.intent.window !== undefined)
            return {...this.receipt(write.intent),window:write.intent.window,code:write.code,lateReceipt:write.lateReceipt};
    }
    /** Include a known command sequence before allocating another one in this game. */
    observeSequence(pair: Pair, sequence: string | null | undefined) {
        const game = JSON.stringify([pair.room.room_id,pair.room.game_id,pair.self.private_stream_id]);
        if (this.sequenceGame !== game) { this.sequenceGame = game; this.sequence = -1n; }
        if (sequence == null || BigInt(sequence) <= this.sequence) return;
        this.sequence = BigInt(sequence);
        // A receipt or echo may clear the pending intent before its paired board catches up.
        if (this.storageKey) {
            try { sessionStorage.setItem('lycan:sequence:'+this.storageKey,JSON.stringify([game,sequence])); }
            catch { /* Continue with the in-memory sequence. */ }
        }
    }
    private remember(intent?: Intent, settled?: Intent) {
        const previous = this.pending;
        if (!intent && previous?.action.action === 'game_chat' && previous.water !== undefined && previous.sequence && previous.result !== 'failed')
            this.unobservedChats.set(JSON.stringify([previous.key,previous.args.text]),previous);
        if (previous !== intent) {
            this.checkedVersion = undefined;
            clearTimeout(this.speechGrace?.timer);
            this.speechGrace = undefined;
        }
        this.pending = intent;
        try {
            if (intent || settled) sessionStorage.setItem(this.storageKey, JSON.stringify(intent ?? settled));
            else if (!previous || JSON.parse(sessionStorage.getItem(this.storageKey) ?? 'null')?.id === previous.id) sessionStorage.removeItem(this.storageKey);
        } catch { /* The in-memory queue remains usable with storage disabled. */ }
    }
    restore(pair: Pair, detached = false, matchesBatch?: (write: Pick<Intent,'step'|'action'|'args'|'window'>) => boolean) {
        const credentials = this.client.credentials;
        if (!credentials) return;
        const key = JSON.stringify(['lycan:pending',this.client.endpoint,credentials.recordingKey,credentials.user_id]);
        if (key === this.storageKey) return;
        this.storageKey = key;
        try {
            const last = JSON.parse(sessionStorage.getItem('lycan:sequence:'+key) ?? 'null');
            if (Array.isArray(last) && typeof last[0] === 'string' && isId(last[1])) {
                this.sequenceGame = last[0]; this.sequence = BigInt(last[1]);
            }
        } catch { /* A pending command and its board can still establish the sequence. */ }
        try {
            const saved = JSON.parse(sessionStorage.getItem(key) ?? 'null');
            if (!object(saved) || !object(saved.action) || !object(saved.args) || typeof saved.id !== 'string' || typeof saved.key !== 'string'
                || !isId(saved.room) || !isId(saved.stream) || (saved.sequence !== undefined && !isId(saved.sequence))
                || (saved.before !== null && !isId(saved.before))
                || !Number.isSafeInteger(saved.attempts) || Number(saved.attempts) < 0) { this.remember(); return; }
            const intent = saved as Intent;
            if (intent.closed && intent.step) {
                if (sameGame(intent,pair)) {
                    this.lastTracked = intent;
                    if (intent.result === 'accepted') this.lastAccepted = intent;
                    this.observeSequence(pair,intent.sequence);
                    if (intent.verified) this.receipts.set(intent,Promise.resolve(intent.verified));
                    if (detached) this.detachedWrite = {intent,code:intent.code,lateReceipt:this.receipt(intent).lateReceipt};
                }
                return;
            }
            this.pending = intent;
            if (sameGame(this.pending,pair)) this.observeSequence(pair,this.pending.sequence);
            if (detached) this.detachedWrite = {intent:this.pending};
            if (matchesBatch && !matchesBatch(intent)) {
                this.finish(intent,'unknown','verification_closed');
                return;
            }
            this.tail = this.verifyPair(this.pending,pair);
        } catch { this.remember(); }
    }

    submit(action: Action, args: Fields) {
        return this.enqueue(action,args)?.finished;
    }
    /** Return the persisted intent ID, or undefined if this draft could not be queued. */
    submitChat(action: Action, text: string) {
        return this.enqueue(action,{text})?.receipt().id;
    }
    submitTracked(action: Action, args: Fields, step: StepRef, independentHandoff?: boolean) {
        return this.enqueue(action,args,step,independentHandoff);
    }
    private enqueue(action: Action, args: Fields, step?: StepRef, independentHandoff?: boolean) {
        const pair = this.client.feed?.pair;
        const key = actionKey(action);
        if (!pair) return;
        this.restore(pair);
        const chat = action.action === 'game_chat' || action.action === 'spectator_chat';
        const ticket = chat ? JSON.stringify([key,args.text]) : key;
        // A confirmed restore may publish its receipt before its cleanup microtask. Queue the successor behind it.
        if (this.held.has(ticket) || (this.restoring && this.pending)) return;
        if (this.pending && !this.held.size) { this.update(this.pending.key,'unknown','unconfirmed'); return; }
        this.held.add(ticket);
        const intent: Intent = {id:localId(),key, action, args, room:pair.room.room_id, game:pair.room.game_id, window:pair.room.window_id,running:pair.room.running,
            stream:pair.self.private_stream_id, before:null, attempts:0,step,independentHandoff};
        this.update(key,'queued');
        const work = this.tail.then(async () => {
            if (this.pending) { intent.result = 'failed'; intent.code = 'queue_busy'; this.update(this.pending.key,'unknown','unconfirmed'); return false; }
            await this.awaitReceiptOrSnapshot(intent,current => this.send(intent,current));
            return intent.result === 'accepted';
        }).catch(e => {
            intent.result = 'failed'; intent.code = e instanceof Error ? e.message : 'invalid_command';
            this.update(key,'failed',intent.code);
            return false;
        }).finally(() => this.held.delete(ticket));
        this.tail = work.then(() => {});
        return {finished:work,receipt:() => this.receipt(intent)};
    }

    // The queue stays serial until the server replies, the paired board confirms the write, or its window closes.
    private async awaitReceiptOrSnapshot(intent: Intent, work: (current: () => boolean) => Promise<void>) {
        let open = true;
        const observed = new Promise<void>(resolve => {
            this.settlePending = (state,code) => {
                if (!open) return;
                open = false;
                // Release the queue now; only the retired step may use its eventual acknowledgement.
                this.finish(intent,state,state === 'unknown' ? 'verification_closed' : code);
                resolve();
            };
        });
        try { await Promise.race([observed,work(() => open)]); }
        finally { open = false; this.settlePending = undefined; this.wireReceipt = undefined; }
    }

    private trackReceipt(intent: Intent, id: RequestIdentity) {
        const attempt = intent.attempts;
        const previous = this.receipts.get(intent);
        const receipt = this.client.connection?.retiredReceipt(id,this.sequenceGame,async reply => {
            const code = reply.error ?? 'invalid_reply';
            if (reply.ok || rejection(code)) this.missingReplies.get(intent)?.delete(attempt);
            // A rejection applies only if no other send of the same intent may still succeed.
            if (!reply.ok && (!rejection(reply.error) || previous && (await previous)?.state !== 'failed')) return;
            if (this.pending !== intent || (!reply.ok && intent.attempts !== attempt)) return;
            const state = reply.ok ? 'accepted' : 'failed';
            if (this.settlePending) this.settlePending(state,reply.ok ? undefined : code);
            else this.finish(intent,state,reply.ok ? undefined : code);
        });
        if (!receipt) return;
        const latest: LateReceipt = receipt.then(reply => reply?.ok ? {state:'accepted'} : rejection(reply?.error));
        this.receipts.set(intent,previous ? combineReceipts(previous,latest) : latest);
    }

    private closeConfirmedSignup(intent: Intent, pair: Pair, settle?: (state: ReceiptState) => void) {
        if (!this.hosted || intent.action.action !== 'sheriff_candidacy' || !sameWindow(intent,pair) ||
            pair.room.current_game?.phase !== 'sheriff_signup') return false;
        const hand = pair.self.current_game;
        const row = hand?.submitted.find(item => item.action === 'sheriff_candidacy');
        if (!hand || !row) return false;
        // A saved amendment from an older host must never replace an existing declaration.
        const confirmed = intent.sequence !== undefined && hand.last_sequence !== null &&
            BigInt(hand.last_sequence) >= BigInt(intent.sequence) && matchesSelection(intent,row);
        const state = confirmed ? 'accepted' : 'signup_closed';
        recordCheck(intent,pair);
        if (settle) settle(state);
        else this.finish(intent,state);
        return true;
    }

    private async send(intent: Intent, current: () => boolean): Promise<void> {
        const {client} = this;
        const pair = client.feed?.pair;
        if (pair && this.closeConfirmedSignup(intent,pair)) return;
        if (pair && this.hosted && !sameWindow(intent,pair)) { this.finish(intent,'failed','stale_window'); return; }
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
                const rows = this.history();
                const delivered = rows.filter(row => row.stream === stream).at(-1)?.event.seq;
                intent.water = delivered && compareSeq(delivered,paired)>0 ? delivered : paired;
                const last = pair.self.current_game?.last_sequence;
                for (const [key,prior] of this.unobservedChats) {
                    if (!sameWindow(prior,pair) || last != null && BigInt(last) >= BigInt(prior.sequence!))
                        this.unobservedChats.delete(key);
                }
                const prior = this.unobservedChats.get(JSON.stringify([intent.key,intent.args.text]));
                if (prior && !matchesChat(prior,pair,rows)) {
                    // Both sends can share a watermark. Require one distinct echo per identical message.
                    intent.water = prior.water;
                    intent.echoCount = (prior.echoCount ?? 1) + 1;
                }
            }
        }
        if (a.action === 'use_skill') data.skill_instance_id = a.skill_instance_id;
        if (a.decision_id !== undefined) data.decision_id = a.decision_id;
        if (a.action !== 'spectator_chat') {
            if (!pair.self.current_game || !isId(intent.game) || !isId(intent.window)) { this.finish(intent,'failed','wrong_game'); return; }
            const previous = pair.self.current_game.last_sequence;
            this.observeSequence(pair,previous);
            if (!intent.sequence) {
                if (this.sequence === UINT64_MAX) { this.finish(intent,'failed','resource_exhausted'); return; }
                intent.sequence = String(this.sequence + 1n);
                intent.before = previous;
                intent.sentVersion = pair.room.version;
            }
            this.observeSequence(pair,intent.sequence);
            if (canInterruptSpeech(a) && intent.knowledgeBefore === undefined && sequenceUnused(intent,previous))
                intent.knowledgeBefore = pair.self.current_game.knowledge?.length;
            Object.assign(data, {game_id:intent.game,window_id:intent.window,sequence:intent.sequence});
        }
        this.remember(intent);
        try {
            this.wireReceipt = client.request('game_request',{data}, (active,id) => {
                if (current()) {
                    if (active && id && intent.sequence !== undefined) this.trackReceipt(intent,id);
                    this.update(intent.key,active ? 'sending' : 'checking');
                }
            });
            await this.wireReceipt;
            if (current()) this.finish(intent,'accepted');
        } catch (e) {
            if (!current()) return;
            this.wireReceipt = undefined;
            const code = e instanceof Error ? e.message : 'invalid_command';
            if (code === 'timeout' && this.receipts.has(intent) && !(e instanceof GameError && e.detail.ok === false)) {
                const missing = this.missingReplies.get(intent) ?? new Set<number>();
                missing.add(intent.attempts);
                this.missingReplies.set(intent,missing);
            }
            if (['disconnected','cancelled','replaced'].includes(code)) { this.update(intent.key,'checking'); return; }
            if (!['timeout','duplicate_action','busy'].includes(code) || (code === 'busy' && a.action === 'spectator_chat')) {
                this.rejectAttempt(intent,code);
                if (['stale_window','deadline_passed','wrong_phase','invalid_target','skill_unavailable','ambiguous_skill','not_allowed'].includes(code)) {
                    void client.refreshPair().catch(() => { /* Incoming snapshots also update available actions. */ });
                }
                return;
            }
            this.update(intent.key,'checking');
            try { await this.check(intent, await client.refreshPair(),current); }
            catch { if (current()) this.finish(intent,'unknown','unconfirmed'); }
        }
    }

    private rejectAttempt(intent: Intent, code: string) {
        // A rejection of a retry cannot settle an earlier send whose transport timer expired.
        if (!this.missingReplies.get(intent)?.size) {
            this.finish(intent,'failed',code);
            return;
        }
        this.awaitingFinalReceipt = intent;
        this.finish(intent,'unknown','unconfirmed');
        void this.receipts.get(intent)?.then(receipt => {
            if (!receipt || this.pending !== intent) return;
            const error = receipt.state === 'failed' ? receipt.code : undefined;
            if (this.settlePending) this.settlePending(receipt.state,error);
            else this.finish(intent,receipt.state,error);
        });
    }

    private finish(intent:Intent, state:State, code?:string) {
        intent.result = state;
        intent.code = code;
        if (state === 'accepted') this.lastAccepted = intent;
        const reopened = isInvalidated(state);
        if (reopened && this.hosted) this.reopenedAction = intent;
        const lateReceipt: LateReceipt | undefined = state === 'unknown' || state === 'speech_ended' || reopened
            ? this.receipts.get(intent) ?? this.wireReceipt?.then(() => ({state:'accepted'}),
                error => error instanceof GameError && error.detail.ok === false ? rejection(error.code) : undefined) : undefined;
        if (lateReceipt) this.receipts.set(intent,lateReceipt);
        if (state === 'unknown' && code !== 'verification_closed') this.remember(intent);
        else this.closeIntent(intent);
        if (this.detachedWrite?.intent === intent) Object.assign(this.detachedWrite,{code,lateReceipt});
        this.update(intent.key,state,code,intent.sequence,lateReceipt);
    }

    private closeIntent(intent: Intent) {
        if (intent.step) {
            intent.closed = true;
            this.lastTracked = intent;
        }
        // Replace the pending write and its terminal evidence in one storage operation.
        this.remember(undefined,intent.step ? intent : undefined);
        const storageKey = this.storageKey;
        if (intent.step) void this.receipt(intent).lateReceipt?.then(reply => {
            if (!reply) return;
            try {
                // A later command owns the slot as soon as it starts. Never overwrite its pending write.
                if (JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')?.id === intent.id)
                    sessionStorage.setItem(storageKey,JSON.stringify({...intent,verified:reply}));
            } catch { /* The live step still receives its result. */ }
        });
    }

    dismiss(code = 'verification_closed') {
        if (this.pending && !this.restoring && !this.held.size) {
            const intent = this.pending;
            intent.code = code;
            intent.result = 'unknown';
            this.closeIntent(intent);
            if (this.detachedWrite?.intent === intent) this.detachedWrite.code = code;
            this.update(intent.key,'unknown',code,intent.sequence,this.receipts.get(intent));
        }
    }

    /** Release an inconclusive write once its original window can no longer accept it. */
    releaseExpired(pair: Pair) {
        if (this.pending?.result === 'unknown' && !sameWindow(this.pending,pair)) this.dismiss();
    }

    private canHandOffSpeech(intent: Intent, pair: Pair) {
        return this.hosted && intent.action.action === 'game_chat' && intent.action.channel === 'game' &&
            sameWindow(intent,pair) && pair.self.actions.some(action => action.action === 'end_speech');
    }

    /** Accept a human chat echo from the live or restored history without initiating verification or a retry. */
    confirmChatEcho(pair: Pair) {
        const intent = this.pending;
        if (this.hosted || !intent?.sequence || intent.result !== 'unknown' || intent.action.action !== 'game_chat'
            || !sameGame(intent,pair) || !matchesChat(intent,pair,this.history())) return;
        if (this.settlePending) this.settlePending('accepted');
        else this.finish(intent,'accepted');
    }

    /** Resolve a lost receipt from later authoritative evidence without repeating the write. */
    reconcileObserved(pair: Pair, finishSpeechAtLimit = false) {
        const intent = this.pending;
        if (!intent?.sequence) return;
        if (!this.settlePending && (intent.result !== 'unknown' || this.restoring || this.held.size)) return;
        const hand = pair.self.current_game;
        if (!hand) return;
        const consumed = hand.last_sequence !== null && BigInt(hand.last_sequence) >= BigInt(intent.sequence);
        if (!sameWindow(intent,pair)) {
            // A new window retires the write but does not prove which choice was applied.
            let state: ReceiptState = 'unknown';
            if (sameGame(intent,pair)) {
                if (intent.action.action === 'end_speech' && consumed) state = 'speech_ended';
                if (intent.action.action === 'game_chat') {
                    if (matchesChat(intent,pair,this.history())) state = 'accepted';
                    // A rehost may still be reading the original echo from the seat's recording.
                    else if (consumed && this.restoring && this.detachedWrite?.intent === intent) return;
                }
            }
            recordCheck(intent,pair);
            this.settlePending?.(state);
            return;
        }
        const observed = intent.action.action === 'game_chat' && matchesChat(intent,pair,this.history()) ? 'accepted'
            : observedAction(intent,pair,hand,consumed);
        if (observed) {
            recordCheck(intent,pair);
            if (this.settlePending) this.settlePending(observed);
            else this.finish(intent,observed);
            return observed === 'accepted';
        }
        // A consumed sequence cannot be replayed. The same speaker may still hand off independently.
        if ((finishSpeechAtLimit || intent.independentHandoff || intent.result === 'unknown') && consumed && this.canHandOffSpeech(intent,pair)) {
            // Give the echo or receipt one transport timeout, leaving time for the handoff on a short clock.
            const now = performance.now(), started = this.speechGrace?.started ?? now;
            const available = (this.client.feed?.deadline ?? Infinity)-started;
            const until = started+Math.min(this.client.settings.timeout,available/2);
            if (!finishSpeechAtLimit && now < until) {
                clearTimeout(this.speechGrace?.timer);
                this.speechGrace = {started,timer:setTimeout(() => {
                    const live = this.client.feed?.pair;
                    if (this.pending === intent && live && !this.client.historyPending) this.reconcileObserved(live);
                },Math.ceil(until-now))};
                return;
            }
            recordCheck(intent,pair);
            if (this.settlePending) this.settlePending('unknown');
            else this.finish(intent,'unknown','verification_closed');
            return;
        }
        if (this.closeConfirmedSignup(intent,pair,this.settlePending)) return;
        if (this.settlePending) return;
        // Recovery found no echo, but this sequence is spent. Keep its late receipt and release the seat.
        if (this.hosted && consumed && intent.action.action === 'game_chat' && intent.action.channel !== 'game') {
            recordCheck(intent,pair);
            this.finish(intent,'unknown','verification_closed');
            return;
        }
        // Some decisions publish no submitted targets. A retired ID cannot accept another answer.
        if (consumed && intent.action.action === 'decision' && !pair.self.actions.some(a => actionKey(a) === intent.key)) {
            recordCheck(intent,pair);
            this.dismiss('decision_closed');
            return;
        }
        if (this.awaitingFinalReceipt !== intent && sequenceUnused(intent,hand.last_sequence) && pair.room.version !== this.checkedVersion) {
            this.checkedVersion = pair.room.version;
            void this.verify();
        }
    }

    private async check(intent:Intent, pair:Pair, current: () => boolean): Promise<void> {
        if (!current()) return;
        recordCheck(intent,pair);
        if (!sameGame(intent,pair)) {
            this.finish(intent,'failed','stale_window'); return;
        }
        if (this.closeConfirmedSignup(intent,pair)) return;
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
        const observed = sameWindow(intent,pair) && hand && observedAction(intent,pair,hand,consumed);
        if (observed) { this.finish(intent,observed); return; }
        if (consumed) {
            if (intent.action.action === 'game_chat') {
                // A live speaker can await the outstanding echo without blocking its handoff on a full replay.
                if (intent.independentHandoff && !this.restoring && this.canHandOffSpeech(intent,pair)) {
                    this.finish(intent,'unknown','unconfirmed');
                    return;
                }
                try {
                    await this.client.recover();
                    if (!current()) return;
                    await this.client.refreshPair();
                    if (!current()) return;
                    const rows = await this.client.history(pair, true);
                    if (!current()) return;
                    const delivered = matchesChat(intent,pair,rows);
                    this.finish(intent, delivered ? 'accepted' : 'unknown', delivered ? undefined : 'unconfirmed');
                } catch { if (current()) this.finish(intent,'unknown','unconfirmed'); }
                return;
            }
            if (intent.action.action === 'end_speech' && !sameWindow(intent,pair)) {
                this.finish(intent,'speech_ended'); return;
            }
            this.finish(intent,'unknown','unconfirmed'); return;
        }
        if (!sameWindow(intent,pair) || !pair.room.running) {
            this.finish(intent,'failed','stale_window'); return;
        }
        if (this.awaitingFinalReceipt === intent) { this.finish(intent,'unknown','unconfirmed'); return; }
        if (!allowed(pair,intent.action,intent.args)) { this.finish(intent,'failed','wrong_phase'); return; }
        if (!sequenceUnused(intent,last)) { this.finish(intent,'unknown','unconfirmed'); return; }
        if (intent.attempts >= this.client.settings.retries) { this.finish(intent,'failed','retry_exhausted'); return; }
        intent.attempts++; this.remember(intent);
        await this.send(intent,current);
    }
    async verify() {
        if (!this.pending || this.restoring || this.held.size) return;
        this.tail = this.verifyPair(this.pending);
        await this.tail;
    }

    private async verifyPair(intent: Intent, pair?: Pair) {
        this.restoring = true;
        if (!pair) this.update(intent.key,'checking');
        try {
            await this.awaitReceiptOrSnapshot(intent,async current => {
                try { await this.check(intent,pair ?? await this.client.refreshPair(),current); }
                catch { if (current()) this.finish(intent,'unknown','unconfirmed'); }
            });
        } finally {
            this.restoring = false;
            if (this.pending?.result === 'unknown') this.update(this.pending.key,'unknown','unconfirmed');
        }
    }
}

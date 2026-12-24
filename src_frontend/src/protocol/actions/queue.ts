import type { GameClient } from '../client.ts';
import type { HistoryEntry } from '../../storage/recordings.ts';
import { compareSeq, GameError, isId, localId, UINT64_MAX, type Action, type Fields, type Pair, type Reply } from '../messages.ts';
import { sameStep, isInvalidated, type Intent, type ReceiptState, type LateReceipt, type State, type StepRef, type Update } from './types.ts';
import { actionKey, allowed, canInterruptSpeech, chatText } from './rules.ts';
import { inspectAction, matchesChat, sameGame, sameWindow, sequenceUnused, signupEvidence } from './evidence.ts';
import { Receipts } from './receipt.ts';
import { ActionStorage } from './storage.ts';

function recordCheck(intent:Intent, pair:Pair) {
    if (intent.step) intent.protocolCheck = {window:pair.room.window_id,version:pair.room.version,
        lastSequence:(pair.self.current_game ?? pair.self.last_result)?.last_sequence ?? null};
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
    private readonly receipts = new Receipts();
    private readonly storage = new ActionStorage();
    private awaitingFinalReceipt?: Intent;
    private speechGrace?: {started:number; timer:ReturnType<typeof setTimeout>};
    private lastAccepted?: Intent;
    private reopenedAction?: Intent;
    private detachedWrite?: {intent:Intent; code?:string; lateReceipt?:LateReceipt};
    private lastTracked?: Intent;
    private readonly unobservedChats = new Map<string,Intent>();
    private restoring = false;
    private held = new Set<string>();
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
        this.storage.saveSequence(game,sequence);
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
        this.storage.save(intent ?? settled,previous);
    }
    /** Retire writes from another game or private stream without discarding same-game verification. */
    releaseOutsideGame(pair:Pair) {
        const intent = this.pending;
        if (!intent || sameGame(intent,pair)) return;
        if (this.settlePending) this.settlePending('unknown');
        else this.finish(intent,'unknown','verification_closed');
    }

    restore(pair: Pair, detached = false, matchesBatch?: (write: Pick<Intent,'step'|'action'|'args'|'window'>) => boolean) {
        this.releaseOutsideGame(pair);
        const credentials = this.client.credentials;
        if (!credentials) return;
        const saved = this.storage.open(this.client.endpoint,credentials);
        if (!saved) return;
        if (saved.sequence) {
            this.sequenceGame = saved.sequence.game;
            this.sequence = saved.sequence.value;
        }
        const intent = saved.intent;
        if (!intent) { this.remember(); return; }
        if (!sameGame(intent,pair)) {
            this.storage.save(undefined,intent);
            return;
        }
        this.observeSequence(pair,intent.sequence);
        if (intent.closed && intent.step) {
            this.lastTracked = intent;
            if (intent.result === 'accepted') this.lastAccepted = intent;
            if (intent.verified) this.receipts.restore(intent,intent.verified);
            if (detached) this.detachedWrite = {intent,code:intent.code,lateReceipt:this.receipt(intent).lateReceipt};
            return;
        }
        this.pending = intent;
        if (detached) this.detachedWrite = {intent:this.pending};
        if (matchesBatch && !matchesBatch(intent)) {
            this.finish(intent,'unknown','verification_closed');
            return;
        }
        this.tail = this.verifyPair(this.pending,pair);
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
        const ticket = JSON.stringify([pair.room.room_id,pair.room.game_id,pair.self.private_stream_id,key,chat ? args.text : null]);
        // A confirmed restore may publish its receipt before its cleanup microtask. Queue the successor behind it.
        if (this.held.has(ticket) || (this.restoring && this.pending)) return;
        if (this.pending && !this.held.size) { this.update(this.pending.key,'unknown','unconfirmed'); return; }
        this.held.add(ticket);
        const intent: Intent = {id:localId(),key, action, args, room:pair.room.room_id, game:pair.room.game_id, window:pair.room.window_id,running:pair.room.running,
            stream:pair.self.private_stream_id, before:null, attempts:0,step,independentHandoff};
        this.update(key,'queued');
        const work = this.tail.then(async () => {
            // The preceding command can be retired by a room switch before this queued task runs.
            const live = this.client.feed?.pair;
            if (live && !sameGame(intent,live)) {
                intent.result = 'failed'; intent.code = 'stale_window';
                return false;
            }
            if (this.pending) { intent.result = 'failed'; intent.code = 'queue_busy'; this.update(this.pending.key,'unknown','unconfirmed'); return false; }
            await this.awaitReceiptOrSnapshot(intent,current => this.send(intent,current));
            return intent.result === 'accepted';
        }).catch(e => {
            intent.result = 'failed'; intent.code = e instanceof GameError ? e.code : 'invalid_command';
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

    private closeConfirmedSignup(intent: Intent, pair: Pair, settle?: (state: ReceiptState) => void) {
        const state = this.hosted ? signupEvidence(intent,pair) : undefined;
        if (!state) return false;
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
                    if (active && id && intent.sequence !== undefined) {
                        this.receipts.track(intent,id,client,this.sequenceGame,reply => {
                            if (this.pending !== intent) return;
                            const code = reply.state === 'failed' ? reply.code : undefined;
                            if (this.settlePending) this.settlePending(reply.state,code);
                            else this.finish(intent,reply.state,code);
                        });
                    }
                    this.update(intent.key,active ? 'sending' : 'checking');
                }
            });
            await this.wireReceipt;
            if (current()) this.finish(intent,'accepted');
        } catch (e) {
            if (!current()) return;
            this.wireReceipt = undefined;
            const code = e instanceof GameError ? e.code : 'invalid_command';
            if (code === 'timeout' && !(e instanceof GameError && e.detail.ok === false)) this.receipts.timeout(intent);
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
        if (!this.receipts.missing(intent)) {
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
            ? this.receipts.retain(intent,this.wireReceipt) : undefined;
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
        if (intent.step) this.storage.saveLate(intent,this.receipt(intent).lateReceipt);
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
        const {inGame,inWindow,consumed,unused,observed} = inspectAction(intent,pair,this.history());
        if (!inWindow) {
            // A rehost may still be reading the original echo from the seat's recording.
            if (!observed && inGame && consumed && intent.action.action === 'game_chat' &&
                this.restoring && this.detachedWrite?.intent === intent) return;
            recordCheck(intent,pair);
            this.settlePending?.(observed ?? 'unknown');
            return;
        }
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
        if (this.awaitingFinalReceipt !== intent && unused && pair.room.version !== this.checkedVersion) {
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
        const {inWindow,consumed,unused,observed} = inspectAction(intent,pair,this.history());
        if (intent.action.action === 'spectator_chat') {
            // Observer messages have no command sequence. Identical text cannot identify the send.
            this.finish(intent,'unknown','unconfirmed'); return;
        }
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
            this.finish(intent,'unknown','unconfirmed'); return;
        }
        if (!inWindow || !pair.room.running) {
            this.finish(intent,'failed','stale_window'); return;
        }
        if (this.awaitingFinalReceipt === intent) { this.finish(intent,'unknown','unconfirmed'); return; }
        if (!allowed(pair,intent.action,intent.args)) { this.finish(intent,'failed','wrong_phase'); return; }
        if (!unused) { this.finish(intent,'unknown','unconfirmed'); return; }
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

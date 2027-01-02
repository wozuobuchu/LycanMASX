import type { GameClient } from '../client.ts';
import type { HistoryEntry } from '../history.ts';
import { GameError, isId, localId, UINT64_MAX, type Action, type Fields, type Pair, type Reply } from '../messages.ts';
import { sameStep, isInvalidated, type Intent, type ReceiptState, type LateReceipt, type LateUpdate, type StepRef, type Update } from './types.ts';
import { actionKey, isSpeechSkill, isLastSequence, passWouldForfeitSkill, type PassScope } from './rules.ts';
import { matchesChat, sameGame, sameWindow, sequenceUnused } from './evidence.ts';
import { ActionDelivery, deliveryError, isInterrupted, isTransient, type Probe } from './delivery.ts';
import { deadlineResult, observationPlan, verificationPlan } from './reconciliation.ts';
import { RetryRound, SpeechGrace } from './retry.ts';
import { Receipts } from './receipt.ts';
import { ActionStorage } from './storage.ts';

function recordCheck(intent:Intent, pair:Pair) {
    const lastSequence = (pair.self.current_game ?? pair.self.last_result)?.last_sequence;
    if (intent.step && isLastSequence(lastSequence))
        intent.protocolCheck = {window:pair.room.window_id,version:pair.room.version,lastSequence};
}

// New executions can verify the same intent. Only the current run owns its wire.
type Execution = {
    intent:Intent;
    open:boolean;
    release:() => void;
    wire?:Promise<Reply>;
};

/** One queue per game identity. Receipts finish the animation; snapshots reconcile lost receipts. */
export class ActionQueue {
    private client: GameClient;
    private update: Update;
    private tail = Promise.resolve();
    private sequenceGame = '';
    private sequence = -1n;
    private pending?: Intent;
    private execution?:Execution;
    // A provisional result can outlive its execution while the seat waits for evidence.
    private retry?:RetryRound;
    private readonly receipts = new Receipts();
    private readonly delivery:ActionDelivery;
    private readonly storage: ActionStorage;
    private awaitingFinalReceipt?: Intent;
    private readonly speechGrace = new SpeechGrace();
    private lastAccepted?: Intent;
    private reopenedAction?: Intent;
    private detachedWrite?: {intent:Intent; code?:string; lateReceipt?:LateReceipt};
    private lastTracked?: Intent;
    private restoring = false;
    private held = new Set<string>();
    private readonly history: () => HistoryEntry[];
    private readonly hosted: boolean;
    private readonly canRetry?: () => boolean;
    private suspended = false;
    private interruption?: string;
    private checkedVersion?: string;
    constructor(client: GameClient, update: Update, history: () => HistoryEntry[] = () => [], hosted = false,
        canRetry?: () => boolean, previous?: ActionQueue) {
        this.client = client; this.update = update; this.history = history; this.hosted = hosted;
        this.delivery = new ActionDelivery(client,this.receipts,update);
        if (hosted) this.canRetry = canRetry;
        this.storage = new ActionStorage(this.canRetry && previous?.suspended ? previous.storage : undefined);
    }
    get hasPending() { return this.pending !== undefined; }
    get pendingState() { return this.pending?.result; }
    get communicationIssue() { return this.interruption; }

    /** Stop the old connection's work without retiring the write that its successor must verify. */
    suspend(reason = 'disconnected') {
        if (!this.canRetry || this.suspended) return;
        this.suspended = true;
        this.speechGrace.cancel();
        this.retry?.cancel();
        if (this.execution) {
            this.execution.open = false;
            this.execution.release();
        }
        const intent = this.pending;
        if (!intent?.step) return;
        this.interruption = intent.transportIssue = reason;
        this.remember(intent);
        this.update(intent.key,'checking');
    }

    private interrupt(code:string) {
        this.suspend(code);
        // A synchronous WebSocket.send failure may precede (or never produce) a close event.
        if (code === 'disconnected') this.client.connection?.close(code);
    }

    private receipt(intent: Intent) {
        const provisional = intent.result === 'unknown' || intent.result === 'speech_ended' || isInvalidated(intent.result);
        return {id:intent.id,step:intent.step,window:intent.window,action:intent.action,args:intent.args,sequence:intent.sequence,
            protocolCheck:intent.protocolCheck && {...intent.protocolCheck,replays:intent.attempts},transportIssue:intent.transportIssue,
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
        if (!isLastSequence(sequence)) return;
        const game = JSON.stringify([pair.room.room_id,pair.room.game_id,pair.self.private_stream_id]);
        if (this.sequenceGame !== game) { this.sequenceGame = game; this.sequence = -1n; }
        if (sequence === null || BigInt(sequence) <= this.sequence) return;
        this.sequence = BigInt(sequence);
        // A receipt or echo may clear the pending intent before its paired board catches up.
        this.storage.saveSequence(game,sequence);
    }
    private remember(intent?: Intent, settled?: Intent) {
        const previous = this.pending;
        if (!intent && previous) {
            this.retry?.cancel();
            this.delivery.retire(previous);
        }
        if (previous !== intent) {
            this.checkedVersion = undefined;
            this.speechGrace.cancel();
        }
        this.pending = intent;
        this.storage.save(intent ?? settled,previous);
    }
    /** Retire writes from another game or private stream without discarding same-game verification. */
    releaseOutsideGame(pair:Pair) {
        const intent = this.pending;
        if (this.suspended || !intent || sameGame(intent,pair)) return;
        this.settle(intent,'unknown','verification_closed');
    }

    restore(pair: Pair, detached = false, matchesBatch?: (write: Pick<Intent,'step'|'action'|'args'|'window'>) => boolean) {
        if (this.suspended) return;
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
            // A restored receipt can precede both its chat echo and the paired board.
            this.delivery.retire(intent);
            this.lastTracked = intent;
            if (intent.result === 'accepted') this.lastAccepted = intent;
            if (intent.verified) this.receipts.restore(intent,intent.verified);
            if (detached) this.detachedWrite = {intent,code:intent.code,lateReceipt:this.receipt(intent).lateReceipt};
            return;
        }
        this.pending = intent;
        if (detached) this.detachedWrite = {intent:this.pending};
        // Only a draft explicitly held before its first send can acquire a missing sequence.
        if ((matchesBatch && !matchesBatch(intent)) || (this.managed(intent) && !intent.sequence && !intent.awaitingSequence)) {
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
    submitTracked(action: Action, args: Fields, step: StepRef, independentHandoff?: boolean, passScope?:PassScope) {
        return this.enqueue(action,args,step,independentHandoff,passScope);
    }
    private enqueue(action: Action, args: Fields, step?: StepRef, independentHandoff?: boolean, passScope?:PassScope) {
        const pair = this.client.feed?.pair;
        const key = actionKey(action);
        if (this.suspended || !pair || (action.action === 'spectator_chat' && this.client.feed?.spectatorChatPending)) return;
        this.restore(pair);
        const chat = action.action === 'game_chat' || action.action === 'spectator_chat';
        const ticket = JSON.stringify([pair.room.room_id,pair.room.game_id,pair.self.private_stream_id,key,chat ? args.text : null]);
        // A confirmed restore may publish its receipt before its cleanup microtask. Queue the successor behind it.
        if (this.held.has(ticket) || (this.restoring && this.pending)) return;
        if (this.pending && !this.held.size) { this.update(this.pending.key,'unknown','unconfirmed'); return; }
        this.held.add(ticket);
        const intent: Intent = {id:localId(),key, action, args, room:pair.room.room_id, game:pair.room.game_id, window:pair.room.window_id,running:pair.room.running,
            stream:pair.self.private_stream_id, before:null, attempts:0,step,independentHandoff,passScope};
        this.update(key,'queued');
        const work = this.tail.then(async () => {
            if (this.suspended) return false;
            // The preceding command can be retired by a room switch before this queued task runs.
            const live = this.client.feed?.pair;
            if (live && !sameGame(intent,live)) {
                intent.result = 'failed'; intent.code = 'stale_window';
                return false;
            }
            if (this.pending) { intent.result = 'failed'; intent.code = 'queue_busy'; this.update(this.pending.key,'unknown','unconfirmed'); return false; }
            await this.awaitReceiptOrSnapshot(intent);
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
    private async awaitReceiptOrSnapshot(intent:Intent, verify?:Pair|true) {
        let release!:() => void;
        const observed = new Promise<void>(resolve => { release = resolve; });
        const run:Execution = {intent,open:true,release};
        this.retry?.cancel();
        this.retry = this.managed(intent) ? new RetryRound(this.client,rejected => this.expireCommand(intent,rejected)) : undefined;
        this.execution = run;
        try { await Promise.race([observed,this.execute(run,verify)]); }
        catch (error) {
            if (!verify) throw error;
            if (run.open) this.finish(intent,'unknown','unconfirmed');
        } finally {
            run.open = false;
            if (this.execution === run) {
                this.execution = undefined;
                this.retry?.cancel();
                const pair = this.client.feed?.pair;
                // Finishing a probe does not finish an inconclusive command on a quiet socket.
                if (!this.suspended && this.pending === intent && pair && sameWindow(intent,pair))
                    this.retry?.watchDeadline(false);
            }
        }
    }

    // External evidence can retire an outstanding read or send before its promise resolves.
    private settle(intent:Intent, state:ReceiptState, code?:string) {
        const run = this.execution;
        if (run && (!run.open || run.intent !== intent)) return;
        if (run) run.open = false;
        this.finish(intent,state,code);
        run?.release();
    }

    private managed(intent: Intent) {
        return !!(this.canRetry && intent.step && intent.action.action !== 'spectator_chat');
    }

    private expireCommand(intent:Intent, rejected:boolean) {
        if (this.pending !== intent || this.suspended) return;
        const pair = this.client.feed?.pair;
        // The snapshot that shortened the deadline may also prove the outcome.
        if (pair) this.reconcileObserved(pair);
        if (this.pending !== intent || this.execution && !this.execution.open) return;
        const outcome = deadlineResult(intent,pair,rejected,this.receipts.missing(intent));
        this.settle(intent,outcome.state,outcome.code);
    }

    private async execute(run:Execution, verify?:Pair|true) {
        const {intent} = run;
        const retry = this.retry;
        const authorized = retry && this.canRetry;
        const feed = this.client.feed;
        const active = () => {
            if (!run.open) return false;
            if (!authorized) return true;
            if (!authorized()) { this.suspend('cancelled'); return false; }
            if (this.client.feed !== feed) { this.finish(intent,'unknown','verification_closed'); return false; }
            return true;
        };
        let wait = false;
        if (verify && (verify === true || sameWindow(intent,verify))) retry?.watchDeadline(false);
        while (run.open) {
            if (wait && retry) {
                this.interruption = intent.transportIssue;
                this.update(intent.key,'checking');
                if (!run.open) return;
                await retry.backoff();
                wait = false;
            }
            if (!active()) return;
            if (verify === true) {
                try { verify = await this.client.refreshPair(); }
                catch (error) {
                    if (!active()) return;
                    const code = error instanceof GameError ? error.code : 'invalid_reply';
                    if (authorized && isInterrupted(error)) { this.interrupt(code); return; }
                    if (!authorized || !isTransient(code)) { this.finish(intent,'unknown','unconfirmed'); return; }
                    intent.transportIssue = code;
                    this.remember(intent);
                    wait = true;
                    continue;
                }
                if (!active()) return;
            }
            if (authorized && verify && this.client.historyPending && sameWindow(intent,verify)) {
                verify = true;
                wait = true;
                continue;
            }
            const probe = verify ? await this.check(run,verify) : await this.send(run);
            if (!run.open || !probe) return;
            verify = true;
            if (retry) {
                const {code,missing} = probe;
                // A later probe or a new connection still owns the same rejected command.
                if (code === 'duplicate_action') intent.duplicate = true;
                else intent.transportIssue = code;
                this.remember(intent);
                wait = retry.afterSend(code,missing);
            }
            if (!wait && run.open) this.update(intent.key,'checking');
        }
    }

    private waitForSequence(intent:Intent) {
        if (this.managed(intent)) intent.transportIssue ??= 'invalid_reply';
        this.finish(intent,'unknown','unconfirmed');
    }

    /** Return the error requiring a fresh pair, or finish this attempt here. */
    private async send(run:Execution):Promise<Probe|undefined> {
        const {intent} = run;
        const prepared = this.delivery.prepare(intent,this.hosted,this.history);
        if (prepared.kind === 'wait_sequence') {
            // Only a draft held before its first send may allocate a number on a later valid board.
            if (intent.sequence === undefined) intent.awaitingSequence = true;
            this.waitForSequence(intent);
            return;
        }
        if (prepared.kind === 'signup') {
            recordCheck(intent,prepared.pair);
            this.finish(intent,prepared.state);
            return;
        }
        if (prepared.kind === 'failed') { this.finish(intent,'failed',prepared.code); return; }
        const {pair,hand} = prepared;
        // Retry and restore can reach a new board without going through the original batch again.
        if (this.hosted && intent.action.action === 'pass' && passWouldForfeitSkill(pair.self.actions,intent.passScope)) {
            recordCheck(intent,pair);
            this.finish(intent,'action_invalidated');
            return;
        }
        const managed = !!this.retry;
        if (hand) {
            const previous = hand.last_sequence;
            this.observeSequence(pair,previous);
            if (!intent.sequence) {
                if (this.sequence === UINT64_MAX) { this.finish(intent,'failed','resource_exhausted'); return; }
                delete intent.awaitingSequence;
                intent.sequence = String(this.sequence + 1n);
                intent.before = previous;
                intent.sentVersion = pair.room.version;
            } else {
                // The wire still requires a valid unused sequence on the live board.
                if (!sequenceUnused(intent,previous)) { this.finish(intent,'unknown','unconfirmed'); return; }
                intent.attempts++;
            }
            this.observeSequence(pair,intent.sequence);
            if ((intent.action.action === 'decision' || isSpeechSkill(intent.action,pair.room.current_game?.phase)) &&
                intent.knowledgeBefore === undefined && sequenceUnused(intent,previous))
                intent.knowledgeBefore = hand.knowledge?.length;
        }
        this.remember(intent);
        try {
            run.wire = this.delivery.send(intent,this.sequenceGame,() => run.open,reply => this.lateReply(intent,reply));
            if (run.open) this.retry?.watchDeadline(false);
            await run.wire;
            if (run.open) this.finish(intent,'accepted');
        } catch (error) {
            if (!run.open) return;
            run.wire = undefined;
            const failure = deliveryError(error,managed,intent.action.action === 'spectator_chat');
            if (failure.kind === 'interrupted') {
                if (managed) this.interrupt(failure.code);
                else this.update(intent.key,'checking');
                return;
            }
            if (failure.kind === 'probe') {
                if (failure.missing) this.receipts.markUnresolved(intent);
                return failure;
            }
            this.rejectAttempt(intent,failure.code);
            if (failure.refresh) {
                void this.client.refreshPair().catch(() => { /* Incoming snapshots also update available actions. */ });
            }
        }
    }

    private lateReply(intent:Intent, reply:LateUpdate) {
        if (this.suspended || this.pending !== intent) return;
        if (reply === 'duplicate_action') {
            if (this.managed(intent)) {
                intent.duplicate = true;
                this.remember(intent);
            }
            return;
        }
        const code = reply.state === 'failed' ? reply.code : undefined;
        if (this.managed(intent) && code && isTransient(code)) {
            if (this.execution && (code === 'busy' || code === 'timeout')) this.retry?.rejected();
            return;
        }
        this.settle(intent,reply.state,code);
    }

    private rejectAttempt(intent: Intent, code: string) {
        // A rejection of a retry cannot settle an earlier send whose transport timer expired.
        if (!this.receipts.missing(intent)) {
            this.finish(intent,'failed',code);
            return;
        }
        this.awaitingFinalReceipt = intent;
        if (this.managed(intent)) intent.noReplay = true;
        this.finish(intent,'unknown','unconfirmed');
        void this.receipts.get(intent)?.then(receipt => {
            if (this.suspended || this.pending !== intent) return;
            if (!receipt) {
                // A duplicate alone is inconclusive. The probe proved the sequence unused,
                // and the other sends may now have all returned explicit rejections.
                if (intent.duplicate && !this.receipts.missing(intent)) this.settle(intent,'failed',code);
                return;
            }
            const error = receipt.state === 'failed' ? receipt.code : undefined;
            this.settle(intent,receipt.state,error);
        });
    }

    private finish(intent:Intent, state:ReceiptState, code?:string, close = state !== 'unknown' || code === 'verification_closed') {
        this.interruption = undefined;
        intent.result = state;
        intent.code = code;
        if (state === 'accepted') this.lastAccepted = intent;
        const reopened = isInvalidated(state);
        if (reopened && this.hosted) this.reopenedAction = intent;
        const lateReceipt: LateReceipt | undefined = state === 'unknown' || state === 'speech_ended' || reopened
            ? this.receipts.retain(intent,this.execution?.wire) : undefined;
        if (close) this.closeIntent(intent);
        else this.remember(intent);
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
        if (!this.suspended && this.pending && !this.restoring && !this.held.size)
            this.finish(this.pending,'unknown',code,true);
    }

    /** Release an inconclusive write once its original window can no longer accept it. */
    releaseExpired(pair: Pair, historyPending = this.client.historyPending) {
        const intent = this.pending;
        if (this.suspended || !intent) return;
        if (sameWindow(intent,pair)) {
            // Calibration can shorten the window during backoff or a stalled snapshot read.
            this.retry?.recalibrate();
            return;
        }
        if (this.managed(intent)) this.reconcileObserved(pair,false,historyPending);
        else if (intent.result === 'unknown') this.dismiss();
    }

    // The paired board may precede its chat echo during replay on the same socket.
    // Retire the transport attempt now, but keep the step until that replay has finished.
    private waitForEcho(intent:Intent) {
        intent.noReplay = true;
        if (this.execution) this.settle(intent,'unknown','unconfirmed');
    }

    private policy(intent:Intent, historyPending:boolean) {
        return {hosted:this.hosted,managed:this.managed(intent),historyPending,
            restoring:this.restoring,awaitingReceipt:this.awaitingFinalReceipt === intent};
    }

    /** Accept a human chat echo from the live or restored history without initiating verification or a retry. */
    confirmChatEcho(pair: Pair) {
        const intent = this.pending;
        if (this.hosted || !intent?.sequence || intent.result !== 'unknown' || intent.action.action !== 'game_chat'
            || !sameGame(intent,pair) || !matchesChat(intent,pair,this.history())) return;
        this.settle(intent,'accepted');
    }

    /** Resolve a lost receipt from later authoritative evidence without repeating the write. */
    reconcileObserved(pair: Pair, finishSpeechAtLimit = false, historyPending = this.client.historyPending) {
        const intent = this.pending;
        if (this.suspended || !intent || !intent.sequence && !intent.awaitingSequence) return;
        if (!this.execution && (intent.result !== 'unknown' || this.restoring || this.held.size)) return;
        const policy = this.policy(intent,historyPending);
        const plan = observationPlan(intent,pair,this.history,{
            ...policy,active:!!this.execution,detached:this.detachedWrite?.intent === intent,finishSpeechAtLimit,
        });
        if (!plan) return;
        // A final observation can settle the command but cannot start a new read or send.
        if (policy.managed && (plan.kind === 'first_send' || plan.kind === 'verify') &&
            performance.now() >= (this.client.feed?.deadline ?? Infinity)) return;
        switch (plan.kind) {
            case 'wait_echo': return this.waitForEcho(intent);
            case 'expired':
                recordCheck(intent,pair);
                if (this.execution || policy.managed) this.settle(intent,plan.state,plan.code);
                return;
            case 'first_send':
                this.tail = this.verifyPair(intent,pair);
                return;
            case 'observed':
                recordCheck(intent,pair);
                this.settle(intent,plan.state);
                return plan.state === 'accepted';
            case 'verify':
                if (pair.room.version !== this.checkedVersion) {
                    this.checkedVersion = pair.room.version;
                    void this.verify();
                }
                return;
        }
        if (policy.managed && plan.consumed && !intent.noReplay) {
            intent.noReplay = true;
            this.remember(intent);
        }
        if (!plan.next) return;
        if (plan.next === 'handoff' && !finishSpeechAtLimit &&
            this.speechGrace.wait(this.client.feed?.deadline,this.client.settings.timeout,() => {
                const live = this.client.feed?.pair;
                if (this.pending === intent && live && !this.client.historyPending) this.reconcileObserved(live);
            })) {
            // Stop transport backoff and keep the spent sequence open for the pending echo.
            if (this.interruption && this.execution) this.settle(intent,'unknown','unconfirmed');
            return;
        }
        recordCheck(intent,pair);
        if (plan.next === 'close_decision') this.dismiss('decision_closed');
        else if (plan.next === 'signup_closed' || plan.next === 'accepted') this.settle(intent,plan.next);
        else this.settle(intent,'unknown','verification_closed');
    }

    private async check(run:Execution, pair:Pair):Promise<Probe|undefined> {
        if (!run.open) return;
        const {intent} = run;
        // A push can confirm the write and retire its permission before the probe resumes.
        const live = this.client.feed?.pair;
        if (live && live !== pair && sameWindow(intent,pair) && sameWindow(intent,live) &&
            isId(live.room.version) && isId(pair.room.version) && BigInt(live.room.version) > BigInt(pair.room.version))
            pair = live;
        recordCheck(intent,pair);
        const policy = this.policy(intent,this.client.historyPending);
        const plan = verificationPlan(intent,pair,this.history,policy);
        switch (plan.kind) {
            case 'result': this.finish(intent,plan.state,plan.code); return;
            case 'wait_sequence': this.waitForSequence(intent); return;
            case 'wait_echo': this.waitForEcho(intent); return;
            case 'duplicate': this.rejectAttempt(intent,'duplicate_action'); return;
            case 'consumed':
                if (policy.managed) intent.noReplay = true;
                if (!plan.recoverChat) { this.finish(intent,'unknown','unconfirmed'); return; }
                try {
                    await this.client.recover();
                    if (!run.open) return;
                    await this.client.refreshPair();
                    if (!run.open) return;
                    const rows = await this.client.history(pair,true);
                    if (!run.open) return;
                    const delivered = matchesChat(intent,pair,rows);
                    this.finish(intent,delivered ? 'accepted' : 'unknown',delivered ? undefined : 'unconfirmed');
                } catch { if (run.open) this.finish(intent,'unknown','unconfirmed'); }
                return;
            case 'replay':
                if (policy.managed) this.interruption = undefined;
                else if (intent.attempts >= this.client.settings.retries) { this.finish(intent,'failed','retry_exhausted'); return; }
        }
        return this.send(run);
    }
    async verify() {
        if (this.suspended || !this.pending || this.restoring || this.held.size) return;
        this.tail = this.verifyPair(this.pending);
        await this.tail;
    }

    private async verifyPair(intent: Intent, pair?: Pair) {
        this.restoring = true;
        if (!pair) this.update(intent.key,'checking');
        try {
            await this.awaitReceiptOrSnapshot(intent,pair ?? true);
        } finally {
            this.restoring = false;
            if (!this.suspended && this.pending?.result === 'unknown') this.update(this.pending.key,'unknown','unconfirmed');
        }
    }
}

import { actionKey, canInterruptSpeech, type StepRef } from '../protocol/actions.ts';
import { compareSeq, type Action, type Fields, type Pair } from '../protocol/messages.ts';
import { RecordingTimeout } from '../storage/recordings.ts';
import { campaignEvidence, type EvidenceFrame } from '../protocol/snapshot-evidence.ts';
import { evidenceLimit, historyAtDecision } from '../protocol/history.ts';
import type { GameSession } from '../session/game-session.svelte';
import { actionMenu, hasApplied, isPrivateChat, signupComplete } from './action-menu.ts';
import { newDiscussion } from './discussion.ts';
import { hasNewAction, pendingActions } from './wake.ts';
import { executeBatch, type PendingBatch, type StepResult } from './batch.ts';
import { MAX_WINDOW_REQUESTS, RETRY_CUTOFF_MS } from './budget.ts';
import { actionResult, holdsPendingBatch } from './action-result.ts';
import { type StepCorrection } from './decision-feedback.ts';
import { isRecall, saveCheckpoint, type recoverProgress } from './decision-recovery.ts';
import type { ToolCall } from './providers.ts';
import type { GameMemory, WindowState, RunnerPhase } from './seat-state.ts';
import { toolPolicy } from './tool-policy.ts';
import { actionsFor, moveArgs, toolName, turnScope } from './action-adapter.ts';
import { recallPage, recallQuery } from './context/recall.ts';

export function reconcileWrite(session:GameSession, state:WindowState, pair:Pair) {
    const batch = state.pendingBatch;
    const canHandOff = state.attempts >= MAX_WINDOW_REQUESTS && batch &&
        batch.remaining[0]?.tool === 'speak' && (session.queue?.pendingState === 'unknown' ||
            batch.remaining.slice(1).every(call => call.tool === 'end_speak'));
    session.queue?.reconcileObserved(pair,!!canHandOff);
}

/** One seat owns at most one live runner. A new window may cancel inference but cannot race a wire submission. */
export class DecisionRunner {
    readonly controller = new AbortController();
    readonly session:GameSession;
    readonly memory:GameMemory;
    readonly window:WindowState;
    readonly pair:Pair;
    readonly offered:Action[];
    readonly currentTurn:() => boolean;
    readonly status:(phase:RunnerPhase) => void;
    readonly archive;
    readonly evidenceFrames:EvidenceFrame[];
    requestStarted = false;
    executing = false;
    private changed?: () => void;

    constructor(session:GameSession, memory:GameMemory, state:WindowState, pair:Pair, evidenceFrames:EvidenceFrame[],
        enabled:() => boolean, status:(phase:RunnerPhase) => void) {
        this.session = session;
        this.memory = memory;
        this.window = state;
        this.pair = pair;
        this.evidenceFrames = evidenceFrames;
        this.offered = actionsFor(pair);
        this.archive = session.client!.recordings;
        this.status = status;
        const turn = turnScope(pair), endpoint = session.endpoint, identity = session.client?.credentials?.recordingKey;
        this.currentTurn = () => !state.expired && !this.controller.signal.aborted && session.online && enabled() &&
            !!session.pair?.room.running && turnScope(session.pair) === turn && session.endpoint === endpoint &&
            session.client?.credentials?.recordingKey === identity && performance.now() < this.deadline();
    }

    deadline = () => this.session.deadline ?? 0;
    active = () => this.currentTurn() && !this.session.historyPending;
    notify() { this.changed?.(); }
    cancel() { this.controller.abort(); this.notify(); }

    checkpoint(batch:PendingBatch) {
        this.window.pendingBatch = batch;
        saveCheckpoint(this.memory,this.window);
    }

    async waitForReplay() {
        while (this.currentTurn() && this.session.historyPending) {
            this.status('syncing');
            await this.waitForChange(this.deadline());
        }
    }

    private waitForChange(until?: number) {
        return new Promise<void>(resolve => {
            const wake = () => { clearTimeout(timer); this.changed = undefined; resolve(); };
            const timer = until === undefined ? undefined : setTimeout(wake,Math.max(1,until-performance.now()));
            this.changed = wake;
        });
    }

    // Bound the time spent waiting for local I/O without cancelling an ongoing notebook write.
    async withArchiveTime<T>(work: () => Promise<T>, active: () => boolean,
        reserveMs = RETRY_CUTOFF_MS): Promise<T | undefined> {
        const timeForArchive = () => (this.session.deadline ?? 0) - performance.now() - reserveMs;
        if (!active() || timeForArchive() <= 0) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let refresh: (() => void) | undefined;
        const interrupted = new Promise<undefined>(resolve => {
            refresh = function refreshDeadline() {
                clearTimeout(timer);
                const delay = timeForArchive();
                if (!active() || delay <= 0) resolve(undefined);
                else timer = setTimeout(refreshDeadline,Math.ceil(delay));
            };
            this.changed = refresh;
            refresh();
        });
        try { return await Promise.race([work(),interrupted]); }
        catch (e) { if (active() && timeForArchive() > 0 && !(e instanceof RecordingTimeout)) throw e; }
        finally {
            clearTimeout(timer);
            if (this.changed === refresh) this.changed = undefined;
        }
    }

    private async submit(action: Action, args: Fields, turn: string, signal: AbortSignal,
        corrections: StepCorrection[], batch: PendingBatch, step: StepRef): Promise<StepResult> {
        const s = this.session;
        const key = actionKey(action);
        const independentHandoff = action.action === 'game_chat' && action.channel === 'game' &&
            batch.remaining.slice(1).every(call => call.tool === 'end_speak');
        const submission = s.queue?.submitTracked(action,args,step,independentHandoff || undefined);
        if (!submission) return {state:'failed',detail:this.memory.text('queueRejectedAction')};
        batch.phase = 'wire';
        this.checkpoint(batch);
        const accepted = await submission.finished;
        // The old connection's clock cannot settle a pending write. Reconcile it on the restored feed.
        while (!accepted && !signal.aborted) {
            if (s.online && s.pair && !s.historyPending) reconcileWrite(s,this.window,s.pair);
            if (s.online && s.pair && (turnScope(s.pair) !== turn || !s.pair.room.running ||
                !s.historyPending && !s.queue?.hasPending)) break;
            await this.waitForChange();
        }
        const receipt = s.queue?.receiptFor(step) ?? submission.receipt();
        const result = actionResult(receipt,args,this.memory.text);
        if (receipt.lateReceipt) corrections.push({step,receipt:receipt.lateReceipt});
        if (receipt.state !== 'accepted') {
            if (!receipt.state || receipt.state === 'unknown' || receipt.state === 'checking') this.window.consumed.set(key,step);
            return result;
        }
        const sequence = receipt.sequence;
        batch.confirmed = {action,args,sequence,commandId:receipt.id,protocolCheck:receipt.protocolCheck};
        this.checkpoint(batch);
        await this.waitForInterruptBoard(action,sequence,turn,signal);
        return result;
    }

    private async waitForInterruptBoard(action: Action, sequence: string | undefined, turn: string, signal: AbortSignal) {
        // Even an accepted interrupt may have been neutralized. Only its paired board can authorize the next step.
        const s = this.session;
        if (canInterruptSpeech(action) && sequence !== undefined) {
            while (!signal.aborted && s.online && s.pair?.room.running && turnScope(s.pair) === turn &&
                !hasApplied(s.pair,sequence) && s.deadline !== null && performance.now() < s.deadline)
                await this.waitForChange(s.deadline);
        }
    }

    private rememberGameAction(pair: Pair, action: Action, args: Fields, sequence?: string) {
        const board = pair.room.current_game!;
        const key = actionKey(action);
        if (action.action === 'pass') this.window.passSequence = sequence;
        if (action.action === 'sheriff_candidacy' && board.phase === 'sheriff_signup') {
            this.window.signupConfirmed = true;
            saveCheckpoint(this.memory,this.window);
        } else if (action.action === 'use_skill') this.window.submittedSkills.set(key,args);
        else if (action.action !== 'game_chat') {
            this.window.consumed.set(key,undefined);
            if (action.action === 'end_speech' || (action.action === 'sheriff_candidacy' && board.speaker === pair.self.current_game!.seat))
                this.window.speechEnded = true;
        }
    }

    private async recall(call:ToolCall, batch:PendingBatch, active:() => boolean): Promise<StepResult> {
        const s = this.session;
        const term = String(call.args.query).trim().slice(0,100) || 'chat';
        const last = this.window.recalled;
        const paging = recallQuery(term,this.memory.language).earlier || term === last?.query;
        if (!batch.recall && paging && !last?.next) return {state:'failed',detail:this.memory.text('noEarlierRecords')};
        if (!active() || batch.window !== this.window.id) return {state:'expired',detail:this.memory.text('recallWindowClosed')};
        const batchId = call.batchId!;
        if (!this.window.allows('recall',batchId)) return {state:'failed',detail:this.memory.text('bothRecallBatchesUsed')};
        const source = s.pair!;
        batch.recall ??= {query:paging ? last!.query : term,cursor:paging ? last?.next : undefined,
            ...evidenceLimit(source,s.history),version:source.room.version};
        // The frozen query is safe to repeat until the runner checkpoints the completed page.
        this.checkpoint(batch);
        const cut = batch.recall, query = cut.query;
        const {window:id,election} = recallQuery(query,this.memory.language);
        // A lookup runs after inference. Freeze this seat's current evidence cut at the start of the step.
        const visible = s.history.filter(row => compareSeq(row.event.seq,cut[row.stream])<=0);
        const reader = s.client!;
        const frames = id || election ? this.evidenceFrames.filter(frame =>
            (!id || frame.window === id) && BigInt(frame.version) <= BigInt(cut.version)) : undefined;
        // The evidence is frozen. A same-window permission refresh only fences the next tool.
        const readable = () => active() || this.currentTurn() && s.awaitingPermissionsOnly;
        const [look, archived] = await this.withArchiveTime(() => Promise.all([
            frames ? reader.recordings?.evidence(source,frames,id,cut.version) : undefined,
            reader.history(source).catch(() => undefined),
        ]),readable) ?? [];
        if (!readable()) return s.historyPending && !reader.windowChanging && s.pair?.room.window_id === batch.window && performance.now() < (s.deadline ?? 0)
            ? {state:'failed',detail:this.memory.text('syncingRecordsRecallAfterSync')} : {state:'expired',detail:this.memory.text('recallWindowClosed')};
        const known = look?.frames ?? frames;
        const snapshots = election && known ? campaignEvidence(known) : known;
        const gap = s.gap || !!s.recoveryError || !reader.recordings || !!look?.gap || !archived;
        const recalled = archived ? historyAtDecision(source,visible,archived,cut) : visible;
        const page = recallPage(recalled,query,cut.cursor,snapshots,source.room.current_game!.participants,this.memory.language);
        this.window.charge('recall',batchId);
        this.window.recalled = {query,...page,gap};
        this.window.followUpReserved = true;
        return {state:'success',detail:gap ? this.memory.text('visibleHistoryRetrievedWithGaps') : this.memory.text('personalHistoryRetrieved'),value:this.window.recalled};
    }

    async execute(batch:PendingBatch, restored:ReturnType<typeof recoverProgress>, replaced:boolean) {
        const {session:s, pair, memory, controller, currentTurn, active} = this;
        const window = this.window.id, turn = turnScope(pair), board = pair.room.current_game!;
        const notes = memory.notebook.begin(batch,this.archive,pair.room.game_id!,pair.self.private_stream_id);
        this.executing = true;
        this.status('executing');
        const corrections:StepCorrection[] = restored?.late ? [restored.late] : [];
        let declaredStanding: boolean | undefined;
        const origin = batch.window;
        const batchId = (batch.remaining[0] ?? batch.completed[0]).batchId!;
        const remember = (action: Action, args: Fields, sequence?: string) => {
            if (!batch.automatic) this.window.charge(toolName(action),batchId);
            if (!isPrivateChat(action)) {
                if (action.action === 'sheriff_candidacy' && board.phase === 'sheriff_signup') declaredStanding = args.standing === true;
                this.rememberGameAction(pair,action,args,sequence);
            }
        };
        batch.priorFailures ??= this.window.failures;
        const recovered = restored?.receipt;
        if (restored) {
            const menu = batch.offered;
            if (origin === window) {
                for (const step of batch.completed) {
                    if (step.state !== 'success') continue;
                    if (step.tool === 'recall' && isRecall(step.value)) this.window.recalled = step.value;
                    const action = menu.find(a => toolName(a) === step.tool);
                    if (action && toolPolicy(step.tool).executor === 'game') remember(action,step.args,step.sequence);
                }
                if (restored.confirmed) {
                    const {action,args,sequence} = restored.confirmed;
                    s.queue?.observeSequence(pair,sequence);
                    remember(action,args,sequence);
                    await this.waitForInterruptBoard(action,sequence,turn,controller.signal);
                } else if (!batch.automatic && recovered && holdsPendingBatch(recovered)) {
                    this.window.charge(batch.remaining[0].tool,batchId);
                }
            }
        }
        const execute = async (call:ToolCall, progress:PendingBatch, action:Action): Promise<StepResult> => {
            const executor = toolPolicy(call.tool).executor;
            if (executor === 'recall') return this.recall(call,progress,active);
            if (executor === 'wait') return {state:'success',detail:this.memory.text('waitingForEvents')};
            if (executor === 'note') {
                // Keep a pending receipt in its original position if the next action needs the clock.
                const work = notes.write(call);
                const waiting = progress.remaining.some(item => item.tool === 'wait') &&
                    pendingActions(batch.offered,progress.completed);
                return await this.withArchiveTime(() => work, () => {
                    if (origin !== window || !active() || replaced) return false;
                    if (!waiting || memory.listening) return true;
                    const live = s.pair!;
                    return !newDiscussion(live,s.history,memory.discussion) &&
                        !hasNewAction(actionMenu(live,s,memory,this.window),waiting);
                }) ?? {state:'note_pending',detail:this.memory.text('savingNotes')};
            }
            const args = moveArgs(s.pair!,action,call.args);
            if (!args) {
                // Reuse the model's validator when a paired snapshot changes the offered arguments.
                const {parseToolInput,toolInput} = await import('./tool-input.ts');
                const {error} = parseToolInput(toolInput(action,[],undefined,memory.text),call.args,false,memory.text);
                return {state:'failed',detail:error ?? this.memory.text('permissionsChangedChooseFromThe')};
            }
            const outcome = await this.submit(action,args,turn,controller.signal,corrections,progress,
                {batchId:call.batchId!,index:call.index});
            if (outcome.state === 'success') remember(action,args,outcome.sequence);
            else if (!batch.automatic && holdsPendingBatch(outcome)) this.window.charge(call.tool,batchId);
            return outcome;
        };
        const context = () => {
            const live = s.pair;
            const signup = live?.room.current_game?.phase === 'sheriff_signup' && signupComplete(live,s,this.window);
            return {text:memory.text,window:live?.room.window_id ?? null,closed:!currentTurn() || this.window.speechEnded || replaced,replayPending:s.historyPending,
                permissions:{live:live?.self.current_game ? actionMenu(live,s,memory,this.window,batchId).filter(a => batch.automatic || this.window.allows(toolName(a),batchId)) : [],
                    signup:signup ? {standing:live.self.current_game!.submitted.find(r => r.action === 'sheriff_candidacy')?.standing ?? declaredStanding} : undefined,
                    passCompleted:this.window.submittedSkills.size > 0 && !this.window.consumed.has('pass')}};
        };
        const steps = await executeBatch(batch,context,execute,progress => this.checkpoint(progress),() => this.waitForReplay(),recovered);
        if (controller.signal.aborted) return;
        this.window.pendingBatch = undefined;
        const pending = steps.some(step => step.state === 'note_pending') ? {
            batch:{...batch,completed:steps,remaining:[]}, work:notes.finish(steps),
        } : undefined;
        if (pending) memory.notebook.pending.push(pending.batch);
        return {steps,corrections,pending};
    }
}

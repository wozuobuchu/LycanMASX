import type { Action, Pair } from '../protocol/messages.ts';
import type { EvidenceFrame } from '../protocol/snapshot-evidence.ts';
import type { GameSession } from '../session/game-session.svelte';
import { RecordingTimeout } from '../storage/recordings.ts';
import { actionsFor } from './action-adapter.ts';
import { executeBatch, stopsBatch, type PendingBatch, type StepResult } from './batch.ts';
import { ARCHIVE_RESERVE_MS } from './budget.ts';
import { isRecall, recordRecalls } from './context/recall-log.ts';
import { saveCheckpoint, seatKey, type recoverProgress } from './decision-recovery.ts';
import { GameCommands } from './execution/game.ts';
import { beginLocalTools } from './execution/local.ts';
import { recall } from './execution/recall.ts';
import type { ToolCall } from './providers.ts';
import type { GameMemory } from './game-memory.ts';
import type { WindowState, RunnerPhase } from './seat-state.ts';
import { toolPolicy } from './tool-policy.ts';

/** One seat owns at most one live runner. A new window may cancel inference but cannot race a wire submission. */
export class DecisionRunner {
    readonly controller = new AbortController();
    readonly session:GameSession;
    readonly memory:GameMemory;
    readonly window:WindowState;
    readonly pair:Pair;
    readonly offered:Action[];
    readonly ownsGame:(live:Pair) => boolean;
    readonly currentTurn:() => boolean;
    readonly status:(phase:RunnerPhase) => void;
    readonly archive;
    readonly evidenceFrames:EvidenceFrame[];
    private authorized = false;
    private batchStarted = false;
    private lastDeadline:number;
    private interrupted = false;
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
        this.lastDeadline = session.deadline ?? 0;
        this.status = status;
        const key = seatKey(session,pair);
        this.ownsGame = live => seatKey(session,live) === key;
        this.currentTurn = () => !state.expired && !this.controller.signal.aborted && session.online && enabled() &&
            !!session.pair?.room.running && !!session.pair.self.current_game && session.pair.room.window_id === state.id &&
            this.ownsGame(session.pair) && performance.now() < this.deadline();
    }

    get requestStarted() { return this.authorized; }
    get executing() { return this.batchStarted; }
    get resumingRequest() { return this.interrupted && this.requestStarted && !this.executing; }

    authorization(started:boolean) { this.authorized = started; }

    /** Claim a paid reply and persist it before a feed update can replace the runner. */
    acceptBatch(batch:PendingBatch) {
        this.batchStarted = true;
        this.checkpoint(batch);
    }

    // A restored clock may shorten an authorized request but cannot extend its original cutoff.
    deadline = () => {
        const s = this.session;
        if (s.online && s.pair?.room.window_id === this.window.id && s.deadline !== null && this.ownsGame(s.pair))
            this.lastDeadline = this.resumingRequest ? Math.min(this.lastDeadline,s.deadline) : s.deadline;
        return this.lastDeadline;
    };
    get disconnected() {
        const s = this.session;
        return !s.identityExpired && (!s.online || !s.pair && (s.pendingRoom || s.bound != null));
    }
    private waitingForConnection() {
        return this.disconnected && !this.controller.signal.aborted && !this.window.expired && performance.now() < this.deadline();
    }
    active = () => this.currentTurn() && !this.session.historyPending;
    notify() {
        if (this.disconnected && !this.controller.signal.aborted) {
            this.interrupted = true;
            const batch = this.window.pendingBatch;
            if (batch && !batch.transportIssue) {
                batch.transportIssue = 'disconnected';
                this.checkpoint(batch);
            }
        }
        this.changed?.();
    }
    cancel() { this.controller.abort(); this.notify(); }

    checkpoint(batch:PendingBatch) {
        // Cancelling releases outstanding waits. Only the successor may settle the saved step.
        if (this.controller.signal.aborted) return;
        if (this.interrupted) batch.transportIssue ??= 'disconnected';
        if (batch.window === this.window.id) {
            const from = this.window.pendingBatch?.completed.length ?? 0;
            if (batch.completed.length > from) recordRecalls(this.window.recallLog,batch.completed.slice(from));
        }
        this.window.pendingBatch = batch;
        saveCheckpoint(this.memory,this.window);
    }

    async waitForReplay(includeDisconnect = false) {
        while (includeDisconnect && this.waitingForConnection() || this.currentTurn() && this.session.historyPending) {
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
    async withArchiveTime<T>(work: () => Promise<T>, active: () => boolean): Promise<T | undefined> {
        const timeForArchive = () => (this.session.deadline ?? 0) - performance.now() - ARCHIVE_RESERVE_MS;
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

    async execute(batch:PendingBatch, restored:ReturnType<typeof recoverProgress>, replaced:boolean) {
        const {session, pair, memory, window:state, controller, currentTurn, active, evidenceFrames, deadline} = this;
        const checkpoint = this.checkpoint.bind(this), withArchiveTime = this.withArchiveTime.bind(this);
        const local = beginLocalTools(batch,this.archive,pair,{session,state,memory,active:() => active() && !replaced,withArchiveTime});
        this.batchStarted = true;
        this.status('executing');
        const game = new GameCommands({
            session,state,memory,pair,signal:controller.signal,deadline,checkpoint,
            ownsGame:this.ownsGame,rehosted:!!restored,
            waitingForConnection:this.waitingForConnection.bind(this),waitForChange:this.waitForChange.bind(this),
        },batch,restored?.receipt);
        batch.priorFailures ??= state.failures;
        const sameWindow = batch.window === state.id;
        if (restored?.late) game.corrections.push(restored.late);
        if (restored && sameWindow) {
            for (const step of batch.completed) {
                const executor = toolPolicy(step.tool).executor;
                if (executor === 'game') game.replay(step,batch.offered);
                if (executor === 'recall' && step.state === 'success' && isRecall(step.value)) state.recalled = step.value;
            }
            if (restored.confirmed) await game.resume(restored.confirmed);
        }

        const execute = (call:ToolCall, progress:PendingBatch, action:Action):Promise<StepResult> => {
            const executor = toolPolicy(call.tool).executor;
            if (executor === 'game') return game.execute(call,progress,action);
            if (executor === 'recall') return recall(call,progress,{
                session,state,memory,evidenceFrames,active,currentTurn,checkpoint,withArchiveTime,
            });
            return local.execute(executor,call,progress);
        };
        const context = () => {
            const live = session.pair;
            // Only the original window may resume. An absent snapshot says nothing about expiry.
            const offline = this.waitingForConnection() && !replaced && !state.speechEnded;
            const closed = !offline && (!currentTurn() || state.speechEnded || replaced);
            return {
                text:memory.text, window:offline ? state.id : live?.room.window_id ?? null,
                closed,replayPending:offline || session.historyPending, permissions:game.permissions(closed || offline ? null : live),
            };
        };
        const steps = await executeBatch(batch,context,execute,checkpoint,async () => {
            // A same-priority recall can be waiting for the feed. Start independent local notes now.
            if (this.disconnected) local.prewrite(state.pendingBatch?.remaining ?? []);
            await this.waitForReplay(true);
        },restored?.receipt);
        if (controller.signal.aborted) return;
        // The entire skill may have disappeared, leaving a different choice in the same window.
        if (sameWindow && steps.some(step => step.state === 'expired' && stopsBatch(step))) state.replacement = true;
        state.pendingBatch = undefined;
        return {steps,corrections:game.corrections,pending:local.detach(steps)};
    }
}

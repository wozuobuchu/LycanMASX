import { ProfileLock } from './profile-lock.ts';
import { translator } from '../i18n/index.ts';
import { uiError } from '../i18n/ui.ts';
import { untrack } from 'svelte';
import { GameSession } from '../session/game-session.svelte';
import { sameStep } from '../protocol/actions.ts';
import { storedIdentity } from '../protocol/servers.ts';
import { localId, type Pair } from '../protocol/messages.ts';
import { providers } from './providers.ts';
import { modelConfig, type Profile } from './profiles.ts';
import { appendEvidence, snapshotEvidence, type EvidenceFrame } from '../protocol/snapshot-evidence.ts';
import type { Recordings } from '../storage/recordings.ts';
import { actionMenu, isPrivateChat, signupComplete } from './action-menu.ts';
import { waitingFor } from './wake.ts';
import { batchExpired, batchOutcome, stopsBatch, windowExpired, type BatchStep, type PendingBatch } from './batch.ts';
import { isNote } from './tool-policy.ts';
import { automaticMove } from './automatic-move.ts';
import { SpeechPreference } from './speech-direction.ts';
import { MAX_WINDOW_REQUESTS, SUBMISSION_MS } from './budget.ts';
import { refreshMoveDeadlines } from './decision/scheduler.ts';
import { observeListening } from './listening.ts';
import { GameMemory } from './game-memory.ts';
import { WindowState, type SeatActivity } from './seat-state.ts';
import { afterRound, correctDecision, mergeFeedback, noteFeedback, roundOutcome,
    type DecisionEntry, type Feedback, type Receipts, type StepCorrection } from './decision-feedback.ts';
import { ownsSavedWrite, readCheckpoint, readFeedback, recoverProgress, restoreMemory, restoreWindow, saveCheckpoint, saveFeedback, seatKey } from './decision-recovery.ts';
import { DecisionRunner } from './decision-runner.ts';
import { reconcileWrite } from './execution/game.ts';
import { automaticBatch } from './execution/handoff.ts';
import { requestDecision, type FailedRequest } from './seat/decision.ts';
import { deliveryState, nextStep, reviewRequest, type AutomaticReason, type SeatWork } from './seat/schedule.ts';

function recordedEntry(entry:DecisionEntry) {
    if (!entry.steps) return entry;
    const steps = entry.steps.map(({expiry,invalidated,invalid,...step}) => step);
    return {...entry,steps,expired:batchExpired(entry.steps)};
}

type RecordingOptions = {
    corrections?:StepCorrection[];
    automaticLabel?:string;
    batch?:PendingBatch;
    notes?:Promise<BatchStep[]>;
};

export class HostedSeat {
    readonly session: GameSession;
    get delivery() { return deliveryState(this.session); }
    private currentProfile: Profile;
    private version = new ProfileLock();
    private get text() { return this.version.active && this.memory.key ? this.memory.text : translator(this.profile.language); }
    get profile() { return this.currentProfile; }
    get locked() { return !!this.session.pair?.room.running || (!this.session.pair && this.version.active); }
    get repairable() { return !this.profile.recoveryOnly && this.blocked === 'model' && !this.locked && !!this.session.pair && this.session.online; }
    replaceProfile(previous:Profile, next:Profile) {
        if (!this.repairable || previous !== this.currentProfile || previous.id !== next.id) return false;
        this.currentProfile = next;
        return true;
    }
    blocked = $state<'room'|'model'|null>(null);
    busy = $state(false);
    activity = $state.raw<SeatActivity>({phase:'idle'});
    calls = $state(0);
    private evidenceFrames:EvidenceFrame[] = [];
    private targetRoom: string | null = null;
    private runner?: DecisionRunner;
    private readonly speech = new SpeechPreference();
    private memory = new GameMemory('');
    private window = new WindowState('');
    private waitTimer?: ReturnType<typeof setTimeout>;
    private configurationFailures = 0;
    private modelError?:{detail:string};
    private disposeEffect: () => void;

    constructor(profile: Profile, onLeft: (issue?:Error) => void) {
        this.currentProfile = $state.raw(profile);
        try {
            const detail = sessionStorage.getItem('lycan:model-error:'+profile.id);
            if (detail !== null) this.modelError = {detail}; // Key presence disables the model, even for an empty message.
        } catch { /* Storage is optional. */ }
        if (this.modelError) this.blocked = 'model';
        this.session = new GameSession({
            // Receive every paired snapshot synchronously. A single reactive flush can span multiple changes.
            snapshot:(pair,_,changedScope) => {
                this.version.observe(pair,this.session.endpoint,this.session.client?.credentials?.recordingKey,this.profile);
                if (changedScope) this.evidenceFrames = [];
                appendEvidence(this.evidenceFrames,snapshotEvidence(pair));
            },
            reset:() => { this.evidenceFrames = []; },
        }, profile.id);
        this.disposeEffect = $effect.root(() => {
            let entered = false;
            $effect(() => {
                const s = this.session;
                const restore=profile.recoveryOnly;
                if (restore && s.pair && (!s.pair.room.running || s.pair.room.game_id!==restore.game || s.bound!==restore.room)) {
                    untrack(()=>onLeft());
                    return;
                }
                if (s.bound !== null || s.management.joining) entered = true;
                // A temporary disconnect also clears bound. Wait for the lobby or definitive loss of the identity.
                else if (entered && !this.busy && !s.pendingRoom && (s.online || s.identityExpired))
                    untrack(() => onLeft(s.identityExpired ? s.issue : undefined));
            });
            $effect(() => {
                // Only input changes reschedule the seat; status rendering is independent.
                const s = this.session;
                const {pair,online} = s;
                const blocked = this.blocked;
                void s.history;
                void s.actionStatus;
                void s.deliveryIssue;
                void s.identityExpired;
                void s.pendingRoom;
                void s.deadline;
                void s.historyPending;
                untrack(() => this.update(online && blocked !== 'room' ? pair : null));
            });
        });
    }
    get managing() { return this.busy || this.session.connecting || this.session.retryScheduled; }

    async join(endpoint: string, room: string, current: () => boolean) {
        await this.manage(async () => {
            const profile = this.profile;
            const s = this.session;
            if ((s.online || s.management.joining) && s.endpoint !== endpoint) throw uiError('leaveThePreviousServerRoom');
            // A manual retry after the reconnect budget runs out can only verify the outstanding join.
            if (s.management.joining) {
                await s.login(endpoint,undefined,true);
                if (!s.online) throw s.issue ?? uiError('loginFailed');
                if (s.bound !== null && s.bound !== this.targetRoom) this.blockWrongRoom();
                return;
            }
            this.targetRoom = room;
            if (!s.online) {
                const existing = storedIdentity(endpoint, profile.id);
                const restore=profile.recoveryOnly;
                if (restore) {
                    if (!existing || existing.recordingKey!==restore.identity || room!==restore.room) throw uiError('missingProfile');
                    await s.login(endpoint,undefined);
                    if (!s.online || s.bound!==room || !s.pair?.room.running || s.pair.room.game_id!==restore.game)
                        throw uiError('missingProfile');
                    return;
                }
                const register = {display_name:profile.nickname,bot:true,
                    avatar:providers[profile.provider].avatar};
                await s.login(endpoint, existing ? undefined : register);
                if (s.online && s.bound === null && existing && s.displayName !== profile.nickname) {
                    if (!await s.op('logout')) throw s.issue ?? uiError('oldAccountRemovalUnconfirmed');
                    await s.login(endpoint,register);
                }
                if (!s.online) throw s.issue ?? uiError('loginFailed');
            }
            if (s.bound !== null && s.bound !== room) {
                this.blockWrongRoom();
                throw uiError('reconnectedElsewhereLeaveFirst');
            }
            if (s.bound === null) {
                // New rooms may take a directory publication cycle to appear. Only retry reads.
                for (let i=0;i<8 && current() && s.online && !s.rooms.some(r=>r.id===room);i++) {
                    await new Promise(resolve=>setTimeout(resolve,200));
                    await s.directory();
                }
                if (!current()) throw uiError('leftPreviousRoom');
                await s.join(room,current);
            }
            if (s.bound !== room) throw s.issue ?? uiError('roomEntryUnconfirmed');
            this.activity = {phase:'joined'};
        });
    }
    async manage(work: () => Promise<void>) {
        if (this.busy) throw uiError('seatStillBusy');
        this.busy = true;
        try { await work(); } finally { this.busy = false; }
    }
    close() {
        this.cancel();
        // A detached write can finish after this profile is already hosted by a new seat.
        this.memory = new GameMemory('');
        this.disposeEffect();
        this.session.reset();
    }
    private cancel() {
        clearTimeout(this.waitTimer);
        this.runner?.cancel();
        if (!this.runner?.executing) this.runner = undefined;
        if (['thinking','queued','syncing'].includes(this.activity.phase)) this.activity = {phase:'idle'};
    }
    private blockWrongRoom() {
        this.blocked = 'room';
        this.cancel();
        this.activity = {phase:'wrong_room'};
    }
    retry(endpoint: string, room: string | null) {
        const s = this.session;
        if (!this.blocked || !s.online || !s.pair || room === null || s.bound !== room || s.endpoint !== endpoint) return;
        this.targetRoom = room;
        this.configurationFailures = 0;
        this.activity = {phase:'idle'};
        if (this.blocked === 'model') {
            this.modelError = undefined;
            try { sessionStorage.removeItem('lycan:model-error:'+this.profile.id); } catch { /* Use the in-memory setting. */ }
            this.window.history.rounds.clear();
            this.window.history.base = 0;
            this.saveBudget();
        }
        this.window.skipStatus = undefined;
        this.blocked = this.modelError ? 'model' : null;
    }
    private async loadNotes(archive: Recordings | null | undefined, game:string, stream:string, memory:GameMemory) {
        await memory.notebook.load(archive,game,stream);
        if (this.memory === memory && this.session.online) this.update(this.session.pair);
    }

    private menu(pair:Pair) {
        return actionMenu(pair,this.session,this.memory,this.window);
    }

    private setFeedback(memory:GameMemory, feedback:Feedback, corrections = memory.feedback?.corrections) {
        if (this.memory !== memory) return;
        memory.feedback = mergeFeedback(memory.feedback,feedback,corrections);
        saveFeedback(memory);
    }

    private setBatchFeedback(memory:GameMemory, batch:Receipts, currentWindow:string) {
        if (batch.window === currentWindow) this.setFeedback(memory,batch);
        else {
            const current = this.memory.feedback?.window === currentWindow ? this.memory.feedback : {window:currentWindow};
            this.setFeedback(memory,{...current,previousBatch:batch});
        }
    }

    private recordDecision(archive:Recordings | null | undefined, memory:GameMemory, pair:Pair,
        entry:DecisionEntry, {corrections = [], automaticLabel, batch, notes}:RecordingOptions = {}) {
        const game = pair.room.game_id!, stream = pair.self.private_stream_id;
        const onError = () => { if (this.memory === memory) this.session.gap = true; };
        const key: [number,string] = batch?.decisionKey ?? [Date.now(),localId()];
        // Local writes and server receipts can finish in either order. Both revise this same entry.
        const persist = () => { void archive?.decision(game,stream,recordedEntry({language:memory.language,...entry}),key).catch(onError); };
        persist();
        const correct = async (late:StepCorrection) => {
            const receipt = await late.receipt;
            if (!receipt) return;
            const sameWindow = this.memory === memory && this.window.id === entry.window;
            const prior = memory.feedback ?? {window:this.window.id};
            const result = correctDecision(entry,prior,late.step,receipt,automaticLabel,memory.text);
            if (!result) return;
            const {decision,feedback,resolved,steps} = result;
            entry = decision;
            if (batch && notes) batch.completed = steps;
            if (sameWindow && entry.kind === 'automatic' && sameStep(this.window.skipStatus?.step,late.step)) {
                const updated = {...this.window.skipStatus!,detail:entry.reason+memory.text('clauseSeparator')+entry.outcome};
                if (this.activity === this.window.skipStatus) this.activity = updated;
                this.window.skipStatus = updated;
            }
            this.setFeedback(memory,feedback,feedback.corrections);
            if (sameWindow) {
                if (windowExpired(resolved)) this.window.expired = true;
                for (const [key,owner] of this.window.consumed) {
                    if (sameStep(owner,late.step) && (receipt.state === 'failed' || key.startsWith('game_chat/')))
                        this.window.consumed.delete(key);
                }
            }
            if (sameWindow && typeof entry.priorFailures === 'number')
                this.window.history.correct(late.step.batchId,steps);
            if (sameWindow || this.memory === memory && notes) this.saveBudget();
            persist();
            if (sameWindow) this.update(this.session.pair);
        };
        for (const late of corrections) void correct(late);
        if (batch && notes) void notes.then(written => {
            // The step order is fixed. Keep any game receipt corrected while the notebook was busy.
            const steps = batch.completed.map((step,i) => step.state === 'note_pending' ? written[i] : step);
            const failures = afterRound(batch.priorFailures ?? 0,roundOutcome(steps));
            entry = {...entry,steps,outcome:batchOutcome(steps,memory.text),failures};
            persist();
            this.settleNotes(batch,steps,memory);
        });
    }

    private saveBudget(reserved = this.window.followUpReserved) {
        this.window.followUpReserved = reserved;
        saveCheckpoint(this.memory,this.window);
    }

    private accountBatch(pair: Pair, steps: BatchStep[], missedAction:boolean) {
        this.window.history.rounds.set(steps[0].batchId!,roundOutcome(steps,missedAction));
        // Preserve follow-ups across local work and changes to chat permissions.
        const waiting = this.window.waitingFor;
        if (waiting) {
            this.saveBudget(!this.memory.listening && (waiting.length > 0 || this.window.followUpReserved));
            return;
        }
        const discussed = steps.some(step => step.state === 'success' &&
            (step.tool === 'faction_chat' || step.tool.startsWith('collaboration_chat_')));
        const followUp = discussed && this.menu(pair).some(a => a.action !== 'game_chat');
        this.saveBudget(!steps.some(stopsBatch) && (this.window.followUpReserved || followUp));
    }

    private skipRemaining(pair: Pair, reason: string, menu = this.menu(pair)) {
        const s = this.session;
        const window = pair.room.window_id!;
        // Try independent obligations immediately. Give a rejected command time to receive updated permissions.
        const now = performance.now();
        let next = Infinity;
        const move = automaticMove(pair,menu.filter(action => {
            const retry = this.window.autoRetryAt.get(JSON.stringify(action));
            if (retry === undefined || retry <= now) return true;
            next = Math.min(next,retry);
            return false;
        }), this.memory.language,this.speech.direction);
        if (!move && next < (s.deadline ?? 0)) this.waitTimer = setTimeout(() => this.update(s.pair),Math.ceil(next-now));
        if (!move && this.window.skipStatus) { this.activity = this.window.skipStatus; return; }
        if (!move) {
            const detail = menu.length ? this.text('stayingSilent') : this.text('noPendingTasks');
            this.recordAutomatic(s.client?.recordings,pair,reason,detail,[]);
            return;
        }
        const {action,args,label} = move;
        this.window.pendingBatch = automaticBatch(window,action,args,reason,label);
        this.saveBudget();
        this.update(pair);
    }

    private recordAutomatic(archive:Recordings | null | undefined, pair:Pair, reason:string, outcome:string,
        steps:BatchStep[], corrections:StepCorrection[] = [], label?:string,
        window = pair.room.window_id!, currentWindow = window, version:string | undefined = window === pair.room.window_id ? pair.room.version : undefined) {
        const memory = this.memory;
        const prior = memory.feedback;
        const detail = reason+memory.text('clauseSeparator')+outcome;
        const modelBeforeAutomatic = prior?.window === window ?
            prior.automatic ? prior.modelBeforeAutomatic : {window,steps:prior.steps,detail:prior.detail} : undefined;
        if (window === currentWindow) {
            const first = steps[0];
            this.activity = this.window.skipStatus = {phase:'result',detail,
                step:first?.batchId ? {batchId:first.batchId,index:first.index} : undefined};
            this.setFeedback(memory,{window,automatic:true,detail,steps:steps.length ? steps : undefined,modelBeforeAutomatic});
        } else this.setBatchFeedback(memory,{window,steps,automatic:true,detail,modelBeforeAutomatic},currentWindow);
        void this.recordDecision(archive,memory,pair,{
            kind:'automatic',seat:pair.self.current_game!.seat,version,window,reason,outcome,steps,
        },{corrections,automaticLabel:label});
    }

    private settleNotes(batch:PendingBatch, steps:BatchStep[], memory:GameMemory) {
        if (this.memory !== memory || !memory.notebook.settle(batch)) return;
        const batchId = steps[0].batchId!;
        const before = this.window.failures;
        if (batch.window === this.window.id) this.window.history.correct(batchId,steps);
        const feedback = noteFeedback(memory.feedback ?? {window:this.window.id},batch.window,batchId,steps);
        this.setFeedback(memory,feedback,feedback.corrections);
        this.saveBudget();
        if (before !== this.window.failures) this.update(this.session.pair);
    }

    private enterWindow(pair:Pair, key:string) {
        const game = pair.room.game_id!, stream = pair.self.private_stream_id, window = pair.room.window_id!;
        this.cancel();
        const saved = readCheckpoint(key);
        const newMemory = key !== this.memory.key;
        if (newMemory) this.memory = restoreMemory(key,saved,readFeedback(key),{
            language:this.version.language ?? this.profile.language,speech:this.speech,window,
        });
        else this.memory.rememberWindow(this.window.recallLog);
        const memory = this.memory;
        const archive = this.session.client!.recordings;
        this.window = restoreWindow(window,saved,memory.notebook.pending);
        if (newMemory || memory.notebook.failed) void this.loadNotes(archive,game,stream,memory);
        if (newMemory) for (const batch of memory.notebook.pending) {
            const work = memory.notebook.begin(batch,archive,game,stream).finish(batch.completed);
            this.recordDecision(archive,memory,pair,{kind:'restored',window:batch.window,version:batch.evidence?.version,
                seat:pair.self.current_game!.seat,steps:batch.completed,outcome:batchOutcome(batch.completed,memory.text),
                priorFailures:batch.priorFailures,failures:afterRound(batch.priorFailures ?? 0,roundOutcome(batch.completed))},
                {batch,notes:work});
        }
    }

    private update(pair: Pair | null) {
        const s = this.session;
        const historyPending = s.historyPending;
        this.runner?.notify();
        if (pair && s.online && pair.room.room_id !== this.targetRoom) this.blockWrongRoom();
        if (pair) s.queue?.releaseExpired(pair,historyPending);
        const key = pair ? seatKey(s,pair) : '';
        // A reconnect may already show the final board. Only this stream can settle the live batch.
        if (this.runner?.executing) {
            if (pair && s.online && !historyPending && this.blocked !== 'room' && key === this.memory.key) {
                s.queue?.restore(pair,false,write => ownsSavedWrite(this.window.pendingBatch,write));
                reconcileWrite(s,this.window,pair);
            }
            return;
        }
        if (!pair?.room.running || !pair.self.current_game || !s.client || !s.online || this.blocked === 'room') {
            clearTimeout(this.waitTimer);
            // An authorized request can already be billable, even before its Worker acknowledges fetch.
            if (!(this.runner?.requestStarted && this.runner.disconnected)) this.cancel();
            return;
        }
        const recovery=this.profile.recoveryOnly;
        if (recovery && (pair.room.room_id!==recovery.room || pair.room.game_id!==recovery.game)) return;
        if (key !== this.memory.key || pair.room.window_id !== this.window.id) this.enterWindow(pair,key);
        const memory = this.memory;
        if (!historyPending) {
            s.queue?.restore(pair,true,write => ownsSavedWrite(this.window.pendingBatch,write));
            reconcileWrite(s,this.window,pair);
        }
        if (!this.window.signupConfirmed && pair.room.current_game!.phase === 'sheriff_signup' && signupComplete(pair,s,this.window)) {
            this.window.signupConfirmed = true;
            this.saveBudget();
            if (!this.runner?.requestStarted && this.runner?.offered.some(a => a.action === 'sheriff_candidacy')) this.cancel();
        }
        if (this.runner) {
            switch (reviewRequest(this.runner,pair,s,memory,this.window,performance.now())) {
                case 'refresh': refreshMoveDeadlines(); return;
                case 'cancel': this.runner.cancel(); return;
                case 'rebuild': this.cancel(); break;
            }
        }
        if (this.delivery !== 'ready' || s.queue?.hasPending || s.deadline === null) return;
        const listening = observeListening(pair,s.history,memory.listening);
        if (listening !== memory.listening) {
            memory.listening = listening;
            this.saveBudget();
        }
        const restored = recoverProgress(this.window,s.queue?.takeRestoredWrite(pair),memory.text);
        if (s.queue?.takeReopenedAction(pair)) {
            this.window.replacement = true;
            this.saveBudget(false);
        }
        clearTimeout(this.waitTimer);
        const now = performance.now();
        const step = nextStep({pair,session:s,memory,state:this.window,restored,wrongVersion:!this.version.matches(this.profile),
            disabled:this.blocked === 'model',remainingMs:s.deadline-now,now:performance.timeOrigin+now});
        switch (step.kind) {
            case 'stop': return;
            case 'idle': this.activity = {phase:'idle'}; return;
            case 'wait':
                this.activity = {phase:step.phase};
                if (step.delay !== undefined) this.waitTimer = setTimeout(() => this.update(s.pair),Math.ceil(step.delay));
                return;
            case 'automatic':
                if (performance.now() < s.deadline) this.skipRemaining(pair,this.automaticReason(step.reason),step.menu);
                return;
            case 'resume':
            case 'request': this.startWork(pair,step); return;
        }
    }

    private automaticReason(reason:AutomaticReason) {
        switch (reason) {
            case 'order': return this.text('directionApplied');
            case 'profile': return this.text('missingProfile');
            case 'disabled': return this.text('modelDisabled',{reason:this.modelError?.detail});
            case 'failures': return this.text('consecutiveFailures',{count:this.window.failures});
            case 'requests': return this.text('allCallsUsed',{count:MAX_WINDOW_REQUESTS});
            case 'handoff': return this.text('onlyHandoffLeft');
            case 'noTargets': return this.text('noSkillTargets');
        }
    }

    private startWork(pair:Pair, work:SeatWork) {
        const s = this.session, memory = this.memory, window = this.window.id;
        const automatic = work.kind === 'resume' && !!work.restored.batch.automatic;
        const runner = this.runner = new DecisionRunner(s,memory,this.window,pair,this.evidenceFrames,
            () => !this.blocked || automatic, phase => { this.activity = {phase}; });
        void this.run(runner,work).catch(() => {
            if (!runner.controller.signal.aborted) {
                this.window.pendingBatch = undefined;
                const detail = this.text('cannotProcessDecision');
                this.activity = {phase:'result',detail};
                this.setFeedback(memory,{window,requestFailed:true,detail});
                if (runner.currentTurn()) { this.window.history.rounds.set(localId(),'failed'); this.saveBudget(); }
            }
        }).finally(() => {
            if (this.runner === runner) {
                this.runner = undefined;
                if (this.activity.phase === 'queued' || this.activity.phase === 'thinking') {
                    const detail = this.memory.feedback?.window === window ? this.memory.feedback.detail : undefined;
                    this.activity = detail === undefined ? {phase:'idle'} : {phase:'result',detail};
                }
                if (s.online) this.update(s.pair);
            }
        });
    }

    private failedRequest(runner:DecisionRunner, decision:FailedRequest) {
        const {pair,memory,currentTurn,deadline,archive} = runner;
        const window = runner.window.id;
        const {entry,error:result} = decision;
        const {batchId,input} = entry;
        const record = (outcome:string, expired=false) => this.recordDecision(archive,memory,pair,{...entry,outcome,expired});
        if (!currentTurn() && !(runner.requestStarted && runner.disconnected && performance.now() < deadline() &&
            !runner.controller.signal.aborted)) {
            const detail = result.detail;
            if (this.runner === runner && !runner.controller.signal.aborted) {
                this.activity = {phase:'result',detail};
                this.setFeedback(memory,{window,requestFailed:true,detail});
            }
            void record(input === null ? detail : this.text('expired'),input !== null); return;
        }
        this.setFeedback(memory,{window,requestFailed:true,detail:result.detail});
        this.activity = {phase:'result',detail:result.detail};
        this.window.history.rounds.set(batchId,'failed');
        this.saveBudget(false);
        this.configurationFailures = result.status === 400 || result.status === 422 ? this.configurationFailures+1 : 0;
        if ((decision.beforeDispatch && result.reason !== 'timeout') || this.configurationFailures >= 2 || [401,402,403,404].includes(result.status ?? 0)) {
            this.modelError = {detail:result.detail};
            try { sessionStorage.setItem('lycan:model-error:'+this.profile.id,result.detail); } catch { /* Keep the in-memory fault. */ }
            this.blocked = 'model';
        }
        void record(result.detail);
    }

    private async run(runner:DecisionRunner, work:SeatWork) {
        const {session:s, pair, memory, currentTurn, deadline, archive} = runner;
        const window = runner.window.id, {passive} = work;
        const restored = work.kind === 'resume' ? work.restored : undefined;
        const decision = work.kind === 'request' ? await requestDecision(runner,{
            ...work,config:modelConfig(this.profile),count:delta => { this.calls += delta; },
        }) : undefined;
        if (decision && 'error' in decision) return this.failedRequest(runner,decision);
        if (this.runner !== runner) return;
        if (decision) this.configurationFailures = 0;
        const batch = restored?.batch ?? decision?.batch;
        if (!batch) {
            if (decision) this.recordDecision(archive,memory,pair,{...decision.entry,outcome:this.text('optionsChangedReassessing')});
            return;
        }
        const executed = await runner.execute(batch,restored,!!decision?.replaced);
        if (!executed) return;
        const {steps,corrections,pending} = executed;
        const {window:origin,offered:menu} = batch;
        const liveWindow = s.pair && runner.ownsGame(s.pair) ? s.pair.room.window_id ?? window : window;
        const same = origin === liveWindow;
        if (origin === this.window.id && steps.some(windowExpired)) this.window.expired = true;
        const outcome = batchOutcome(steps,this.text);
        if (batch.automatic) {
            const {reason,label} = batch.automatic;
            if (same && steps.some(step => step.state === 'failed') && menu[0]) this.window.autoRetryAt.set(JSON.stringify(menu[0]),performance.now()+1000);
            this.recordAutomatic(archive,pair,reason,label+memory.text('clauseSeparator')+outcome,steps,corrections,label,origin,liveWindow,batch.evidence?.version);
            this.saveBudget();
            return;
        }
        const substantive = steps.filter(step => step.tool !== 'set_speech_direction');
        const missedAction = !passive && !substantive.length && same && currentTurn() &&
            this.menu(s.pair!).some(action => !isPrivateChat(action));
        const detail = missedAction ? memory.text('directionOnly') : undefined;
        this.setBatchFeedback(memory,{window:origin,steps,detail},liveWindow);
        const notesOnly = substantive.length > 0 && substantive.every(step => isNote(step.tool));
        // Local writes can finish before the feed returns. Preserve their original window's
        // failure history and reply-time budget. Only update() may resume play after recovery.
        const account = same && (currentTurn() ||
            notesOnly && runner.disconnected && origin === window && !runner.window.expired);
        if (account) {
            batch.priorFailures = this.window.failures;
            if (pending) pending.batch.priorFailures = batch.priorFailures;
            // A passive preference change ends this turn even when a previous request failed.
            this.window.waitingFor = passive && !substantive.length ? [] : waitingFor(menu,steps);
            this.accountBatch(s.pair ?? pair,steps,missedAction);
            if (missedAction && deadline()-performance.now() <= SUBMISSION_MS)
                this.skipRemaining(s.pair!,memory.text('directionOnly'));
        } else this.saveBudget();
        if (account && notesOnly && roundOutcome(steps) !== 'failed') this.saveBudget(true);
        this.activity = {phase:'result',detail:outcome};
        const entry = decision?.entry ?? {kind:'restored',seat:pair.self.current_game!.seat,version:batch.evidence?.version,window:origin};
        this.recordDecision(archive,memory,pair,{...entry,outcome,steps,priorFailures:batch.priorFailures,
            failures:afterRound(batch.priorFailures ?? 0,roundOutcome(steps,missedAction))},{corrections,batch:pending?.batch ?? batch,notes:pending?.work});
    }
}

import { untrack } from 'svelte';
import { Session } from '../ui/session.svelte';
import { actionKey, sameStep } from '../protocol/actions.ts';
import { storedIdentity } from '../protocol/servers.ts';
import { localId, type Action, type Pair } from '../protocol/messages.ts';
import { providers } from './providers.ts';
import { modelConfig, type Profile } from './profiles.ts';
import type { Recordings } from '../storage/recordings.ts';
import { refundBatch } from '../storage/batches.ts';
import { actionMenu, isPrivateChat, onlyFinishingActions, sameOptions, signupComplete, waitEvidence } from './action-menu.ts';
import { batchOutcome, startBatch, stopsBatch, windowExpired, type BatchStep, type PendingBatch } from './batch.ts';
import { isNote, toolPolicy } from './tool-policy.ts';
import { actionsFor, automaticMove, toolName, turnScope } from './turn.ts';
import { canDispatch, dispatchMargin, exhausted, MAX_WINDOW_REQUESTS, RETRY_CUTOFF_MS, WAIT_ACTION_RESERVE_MS } from './budget.ts';
import { refreshMoveDeadlines } from './scheduler.ts';
import { listeningDelay, observeListening } from './listening.ts';
import { GameMemory, WindowState } from './seat-state.ts';
import { afterRound, correctDecision, holdsPendingBatch, mergeFeedback, noteFeedback, roundOutcome,
    type DecisionEntry, type Feedback, type Receipts, type StepCorrection } from './decision-feedback.ts';
import { ownsSavedWrite, readCheckpoint, readFeedback, recoverProgress, restoreMemory, restoreWindow, saveCheckpoint, saveFeedback } from './decision-recovery.ts';
import { DecisionRunner, reconcileWrite } from './decision-runner.ts';
import { requestDecision, type RequestOptions } from './decision-request.ts';

// Non-blocking errors are feedback for the next decision, not a reason to ignore wait.
function choseWait(steps: BatchStep[]) {
    return steps.some(step => step.tool === 'wait' && step.state === 'success') &&
        !steps.some(step => stopsBatch(step));
}

type RecordingOptions = {
    corrections?:StepCorrection[];
    automaticLabel?:string;
    batch?:PendingBatch;
    notes?:Promise<BatchStep[]>;
};

export class HostedSeat {
    readonly session: Session;
    profile: Profile;
    blocked = $state<'room'|'model'|null>(null);
    busy = $state(false);
    status = $state('待机');
    calls = $state(0);
    private targetRoom: string | null = null;
    private scope = '';
    private runner?: DecisionRunner;
    private memory = new GameMemory('');
    private window = new WindowState('');
    private waitTimer?: ReturnType<typeof setTimeout>;
    private configurationFailures = 0;
    private modelError = '';
    private disposeEffect: () => void;

    constructor(profile: Profile, onLeft: () => void) {
        this.profile = $state.raw(profile);
        try { this.modelError = sessionStorage.getItem('lycan:model-error:'+profile.id) ?? ''; } catch { /* Storage is optional. */ }
        if (this.modelError) this.blocked = 'model';
        this.session = new Session(() => {}, profile.id);
        this.disposeEffect = $effect.root(() => {
            let entered = false;
            $effect(() => {
                const s = this.session;
                if (s.bound !== null) entered = true;
                // A disconnect also clears bound. Only an online, confirmed lobby ends the seat.
                else if (entered && s.online && !s.pendingRoom && !this.busy) untrack(onLeft);
            });
            $effect(() => {
                // Only input changes reschedule the seat; status rendering is independent.
                const {pair,online,history,actionStatus,deadline,historyPending} = this.session;
                const blocked = this.blocked;
                untrack(() => this.update(online && blocked !== 'room' ? pair : null, deadline, history.length, actionStatus?.state, historyPending));
            });
        });
    }
    async join(endpoint: string, room: string, current: () => boolean) {
        await this.manage(async () => {
            const profile = this.profile;
            const s = this.session;
            if (s.online && s.endpoint !== endpoint) throw new Error('请先退出原服务器的房间');
            this.targetRoom = room;
            if (!s.online) {
                const existing = storedIdentity(endpoint, profile.id);
                const register = {display_name:profile.nickname,bot:true,
                    avatar:providers[profile.provider].avatar};
                await s.login(endpoint, existing ? undefined : register);
                if (s.online && s.bound === null && existing && s.displayName !== profile.nickname) {
                    if (!await s.op('logout')) throw new Error(s.notice || '旧身份注销结果未确认');
                    await s.login(endpoint,register);
                }
                if (!s.online) throw new Error(s.notice || '登录失败');
            }
            if (s.bound !== null && s.bound !== room) {
                this.blockWrongRoom();
                throw new Error('已恢复到其他房间，请先退出');
            }
            if (s.bound === null) {
                // New rooms may take a directory publication cycle to appear. Only retry reads.
                for (let i=0;i<8 && current() && s.online && !s.rooms.some(r=>r.id===room);i++) {
                    await new Promise(resolve=>setTimeout(resolve,200));
                    await s.directory();
                }
                if (!current()) throw new Error('已离开原房间');
                await s.join(room,current);
            }
            if (s.bound !== room) throw new Error(s.notice || s.managementStatus || '入房结果未确认');
            this.status = '已入房';
        });
    }
    async manage(work: () => Promise<void>) {
        if (this.busy) throw new Error('此席位正在处理上一项操作');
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
        if (['思考','排队','等待对局记录同步'].includes(this.status)) this.status = '待机';
    }
    private blockWrongRoom() {
        this.blocked = 'room';
        this.cancel();
        this.status = '恢复到其他房间，等待核对';
    }
    retry(endpoint: string, room: string | null) {
        const s = this.session;
        if (!this.blocked || !s.online || !s.pair || room === null || s.bound !== room || s.endpoint !== endpoint) return;
        this.targetRoom = room;
        this.configurationFailures = 0;
        this.status = '待机';
        if (this.blocked === 'model') {
            this.modelError = '';
            try { sessionStorage.removeItem('lycan:model-error:'+this.profile.id); } catch { /* Use the in-memory setting. */ }
            this.window.history.rounds.clear();
            this.window.history.base = 0;
            this.saveBudget();
        }
        this.window.skipStatus = '';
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
        const persist = () => { void archive?.decision(game,stream,entry,key).catch(onError); };
        persist();
        const correct = async (late:StepCorrection) => {
            const receipt = await late.receipt;
            if (!receipt) return;
            const sameWindow = this.memory === memory && this.window.id === entry.window;
            const prior = memory.feedback ?? {window:this.window.id};
            const result = correctDecision(entry,prior,late.step,receipt,automaticLabel);
            if (!result) return;
            const {decision,feedback,resolved,steps} = result;
            entry = decision;
            if (batch && notes) batch.completed = steps;
            if (sameWindow && feedback.detail && feedback.detail !== prior.detail) {
                if (this.window.skipStatus === prior.detail) this.window.skipStatus = feedback.detail;
                if (this.status === prior.detail) this.status = feedback.detail;
            }
            this.setFeedback(memory,feedback,feedback.corrections);
            if (sameWindow) {
                if (windowExpired(resolved)) this.window.expired = true;
                const group = toolPolicy(resolved.tool).batchGroup;
                if (receipt.state === 'accepted' && entry.kind !== 'automatic') this.window.charge(resolved.tool,late.step.batchId);
                if (group !== null && receipt.state === 'failed' && !steps.some(step => toolPolicy(step.tool).batchGroup === group &&
                    (step.state === 'success' || holdsPendingBatch(step)))) {
                    refundBatch(this.window.toolBatches[group],late.step.batchId);
                }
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
            entry = {...entry,steps,outcome:batchOutcome(steps),failures};
            persist();
            this.settleNotes(batch,steps,memory);
        });
    }

    private saveBudget(reserved = this.window.followUpReserved) {
        this.window.followUpReserved = reserved;
        saveCheckpoint(this.memory,this.window);
    }

    private accountBatch(pair: Pair, steps: BatchStep[]) {
        this.window.history.rounds.set(steps[0].batchId!,roundOutcome(steps));
        // Only continuations of successful work can use a late model slot.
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
        }));
        if (!move && next < (s.deadline ?? 0)) this.waitTimer = setTimeout(() => this.update(s.pair),Math.ceil(next-now));
        if (!move && this.window.skipStatus) { this.status = this.window.skipStatus; return; }
        if (!move) {
            const detail = menu.length ? '本席保持沉默' : '本席无待办';
            this.recordAutomatic(pair,reason,detail,[]);
            return;
        }
        const {action,args,label} = move;
        const batch = startBatch(window,[{batchId:localId(),id:actionKey(action),index:0,tool:toolName(action),args}],[action]);
        batch.automatic = {reason,label};
        this.window.pendingBatch = batch;
        this.saveBudget();
        this.update(pair);
    }

    private recordAutomatic(pair:Pair, reason:string, outcome:string, steps:BatchStep[], corrections:StepCorrection[] = [], label?:string,
        window = pair.room.window_id!, currentWindow = window, version:string | undefined = window === pair.room.window_id ? pair.room.version : undefined) {
        const memory = this.memory;
        const prior = this.memory.feedback;
        const modelBeforeAutomatic = prior?.window === window ?
            prior.automatic ? prior.modelBeforeAutomatic : {window,steps:prior.steps,detail:prior.detail} : undefined;
        if (window === currentWindow) {
            this.status = this.window.skipStatus = reason+'，'+outcome;
            this.setFeedback(memory,{window,automatic:true,detail:this.status,steps:steps.length ? steps : undefined,modelBeforeAutomatic});
        } else this.setBatchFeedback(memory,{window,steps,automatic:true,detail:reason+'，'+outcome,modelBeforeAutomatic},currentWindow);
        void this.recordDecision(this.session.client?.recordings,memory,pair,{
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

    private update(pair: Pair | null, _deadline = this.session.deadline, _historyLength?: number, _state?: string,
        historyPending = this.session.historyPending) {
        const s = this.session;
        this.runner?.notify();
        if (pair && s.online && pair.room.room_id !== this.targetRoom) this.blockWrongRoom();
        if (pair) s.queue?.releaseExpired(pair);
        if (!pair?.room.running || !pair.self.current_game || !s.client || !s.online || this.blocked === 'room') {
            if (!this.runner?.executing) this.cancel();
            return;
        }
        // Reconcile the in-flight command before dispatching another batch for this seat.
        if (this.runner?.executing) {
            if (!historyPending) {
                s.queue?.restore(pair,false,write => ownsSavedWrite(this.window.pendingBatch,write));
                reconcileWrite(s,this.window,pair);
            }
            return;
        }
        const turn = turnScope(pair);
        const identity = s.client.credentials?.recordingKey;
        const scope = JSON.stringify([s.endpoint,identity,turn]);
        const game = pair.room.game_id!;
        const stream = pair.self.private_stream_id;
        const key = JSON.stringify([s.endpoint,identity,pair.self.user_id,pair.room.room_id,game,stream]);
        const board = pair.room.current_game!;
        const window = pair.room.window_id!;
        if (scope !== this.scope) {
            this.cancel();
            this.scope = scope;
            const saved = readCheckpoint(key);
            const newMemory = key !== this.memory.key;
            if (newMemory) this.memory = restoreMemory(key,saved,readFeedback(key));
            const memory = this.memory;
            const archive = s.client.recordings;
            this.window = restoreWindow(window,saved,memory.notebook.pending);
            if (newMemory || memory.notebook.failed) void this.loadNotes(archive,game,stream,memory);
            if (newMemory) for (const batch of memory.notebook.pending) {
                const work = memory.notebook.begin(batch,archive,game,stream).finish(batch.completed);
                this.recordDecision(archive,memory,pair,{kind:'restored',window:batch.window,version:batch.evidence?.version,
                    seat:pair.self.current_game.seat,steps:batch.completed,outcome:batchOutcome(batch.completed),
                    priorFailures:batch.priorFailures,failures:afterRound(batch.priorFailures ?? 0,roundOutcome(batch.completed))},
                    {batch,notes:work});
            }
        }
        const memory = this.memory;
        if (!historyPending) {
            s.queue?.restore(pair,true,write => ownsSavedWrite(this.window.pendingBatch,write));
            reconcileWrite(s,this.window,pair);
        }
        if (!this.window.signupConfirmed && board.phase === 'sheriff_signup' && signupComplete(pair,s,this.window)) {
            this.window.signupConfirmed = true;
            this.saveBudget();
            if (!this.runner?.requestStarted && this.runner?.offered.some(a => a.action === 'sheriff_candidacy')) this.cancel();
        }
        const deadline = () => s.deadline ?? 0;
        const requestBudget = () => this.window.budget(!!memory.listening);
        const budget = () => canDispatch(requestBudget(),deadline()-performance.now());
        const replace = () => {
            this.window.replacement = true;
            this.saveBudget(false);
        };
        // An updated hand can remove the last choice while the model is queued or thinking.
        if (this.runner && !historyPending && !s.queue?.hasPending && !this.window.pendingBatch && performance.now() < deadline() &&
            onlyFinishingActions(this.menu(pair).filter(a => this.window.allows(toolName(a))))) this.cancel();
        if (this.runner) {
            // Let the scheduler report an expired deadline. An uncharged retry can lose its budget earlier.
            if (!budget() && !this.runner.requestStarted) {
                if (s.deadline !== null && s.deadline <= performance.now()) refreshMoveDeadlines();
                else this.runner.cancel();
                return;
            }
            if (historyPending || this.runner.requestStarted ||
                sameOptions(this.runner.offered,actionsFor(pair))) { refreshMoveDeadlines(); return; }
            // Rebuild the unsent prompt with the same permit. Only a dispatched request needs replacement.
            this.cancel();
        }
        if (historyPending || s.queue?.hasPending || s.deadline === null) return;
        // Freeze the same evidence cut as the prompt, including when replacing an unsent prompt.
        const listening = observeListening(pair,s.history,this.memory.listening);
        if (listening !== this.memory.listening) {
            this.memory.listening = listening;
            this.saveBudget();
        }
        const restored = recoverProgress(this.window,s.queue?.takeRestoredWrite(pair));
        if (s.queue?.takeReopenedAction(pair)) replace();
        const permit = requestBudget();
        if (!restored && this.window.expired) return;
        const skipReason = this.blocked === 'model' ? '模型停用（'+this.modelError+'）' :
            this.window.finishAutomatically === 'wait' ? '临近截止且无新消息，再次选择等待' :
            this.window.finishAutomatically === 'notes' ? '最后 8 秒仅收到笔记' : exhausted(permit);
        if (!restored && skipReason) {
            clearTimeout(this.waitTimer);
            if (performance.now() < s.deadline) void this.skipRemaining(pair,skipReason);
            return;
        }
        clearTimeout(this.waitTimer);
        const available = this.menu(pair);
        let menu = available.filter(a => this.window.allows(toolName(a)));
        if (!restored && menu.every(isPrivateChat) && available.some(a => a.action !== 'game_chat')) {
            if (performance.now() < s.deadline)
                this.skipRemaining(pair,'本窗可用行动已用完两批',available.filter(a => a.action !== 'game_chat'));
            return;
        }
        if (!restored && !menu.length) {
            this.status = '待机';
            return;
        }
        const passive = (board.speaker != null && board.speaker !== pair.self.current_game.seat) ||
            menu.every(isPrivateChat);
        if (!restored) {
            // At the hard cap a private message alone cannot leave another fetch for the ballot or invitation.
            if (!passive && this.window.attempts === MAX_WINDOW_REQUESTS - 1) menu = menu.filter(a => !isPrivateChat(a));
            if (onlyFinishingActions(menu)) {
                if (performance.now() < s.deadline) this.skipRemaining(pair,'本窗只剩结束行动',menu);
                return;
            }
            if (!budget()) return;
        }
        const rows = s.history;
        const newRejection = this.memory.feedback?.corrections?.some(step => step.window === window && step.state === 'failed' && !isNote(step.tool));
        const prior = memory.feedback;
        const lastSteps = prior?.window === window ? prior.steps ?? [] : [];
        const waited = !prior?.detail && choseWait(lastSteps);
        // A partial failure can need a correction without increasing the failure streak.
        const retry = !waited && (this.window.failures > 0 || lastSteps.some(step => step.state === 'failed'));
        // A discarded answer still needs a decision on the current options, even without another public line.
        const continuation = this.window.replacement || this.window.followUpReserved || retry || newRejection;
        // A Worker startup timeout can leave the original evidence unsent even on a retry.
        const cooldown = listening && listeningDelay(listening,performance.timeOrigin+performance.now());
        // An ordinary retry needs time to start its Worker before the eight-second cutoff.
        const dispatchReserve = RETRY_CUTOFF_MS + dispatchMargin(permit);
        let deadlineWake = false;
        if (!restored) {
            if (listening && !continuation) {
                if (cooldown !== 0) {
                    this.status = '等待新事件';
                    if (cooldown !== undefined && canDispatch(permit,deadline()-performance.now()-cooldown))
                        this.waitTimer = setTimeout(() => this.update(s.pair),Math.ceil(cooldown));
                    return;
                }
            }
            if (!listening && this.window.waitBasis && this.window.waitBasis === waitEvidence(pair,rows) && !newRejection) {
                if (passive) { this.status = '等待新事件'; return; }
                const delay = deadline() - performance.now() - WAIT_ACTION_RESERVE_MS;
                if (delay > 0) {
                    this.status = '等待新事件';
                    this.waitTimer = setTimeout(() => this.update(s.pair),Math.ceil(delay));
                    return;
                }
                deadlineWake = true;
            }
            if (!memory.notebook.busy && memory.notebook.loading) {
                const delay = deadline() - performance.now() - dispatchReserve;
                if (delay > 0) {
                    this.status = '等待读取笔记';
                    this.waitTimer = setTimeout(() => this.update(s.pair),Math.ceil(delay));
                    return;
                }
            }
        }
        this.window.waitBasis = '';
        const runner = this.runner = new DecisionRunner(s,memory,this.window,pair,
            () => !this.blocked || !!restored?.batch.automatic, text => { this.status = text; });
        void this.decide(runner,restored,{config:modelConfig(this.profile),menu,permit,passive,deadlineWake,
            cooldown,dispatchReserve,count:delta => { this.calls += delta; }}).catch(() => {
            if (!runner.controller.signal.aborted) {
                this.window.pendingBatch = undefined;
                this.status = '无法处理本席决策';
                this.setFeedback(memory,{window,detail:this.status});
                if (runner.currentTurn()) { this.window.history.rounds.set(localId(),'failed'); this.saveBudget(); }
            }
        }).finally(() => {
            if (this.runner === runner) {
                this.runner = undefined;
                if (this.status === '排队' || this.status === '思考')
                    this.status = (this.memory.feedback?.window === window ? this.memory.feedback.detail : undefined) ?? '待机';
                if (s.online) this.update(s.pair);
            }
        });
    }

    private async decide(runner:DecisionRunner, restored:ReturnType<typeof recoverProgress>, options:RequestOptions) {
        const {session:s, pair, memory, currentTurn, active, deadline, archive} = runner;
        const window = runner.window.id, {passive} = options, listening = memory.listening;
        const decision = restored ? undefined : await requestDecision(runner,options);
        if (decision?.error) {
            const {entry,error:result} = decision;
            const {batchId,input} = entry;
            const record = (outcome: string) => this.recordDecision(archive,memory,pair,{...entry,outcome});
            if (!currentTurn()) {
                const detail = result.detail;
                if (this.runner === runner && !runner.controller.signal.aborted) {
                    this.status = detail;
                    this.setFeedback(memory,{window,detail});
                }
                void record(input === null ? detail : '已过期'); return;
            }
            this.setFeedback(memory,{window,detail:result.detail});
            this.status = result.detail;
            this.window.history.rounds.set(batchId,'failed');
            this.saveBudget(false);
            this.configurationFailures = result.status === 400 || result.status === 422 ? this.configurationFailures+1 : 0;
            if ((decision.beforeDispatch && result.reason !== 'timeout') || this.configurationFailures >= 2 || [401,402,403,404].includes(result.status ?? 0)) {
                this.modelError = result.detail;
                try { sessionStorage.setItem('lycan:model-error:'+this.profile.id,result.detail); } catch { /* Keep the in-memory fault. */ }
                this.blocked = 'model';
            }
            void record(result.detail); return;
        }
        if (this.runner !== runner) return;
        if (decision) this.configurationFailures = 0;
        const batch = restored?.batch ?? decision?.batch;
        if (!batch) {
            if (decision) this.recordDecision(archive,memory,pair,{...decision.entry,outcome:'行动选项变化，重新评估'});
            return;
        }
        const executed = await runner.execute(batch,restored,!!decision?.replaced,passive);
        if (!executed) return;
        const {steps,corrections,pending} = executed;
        const {window:origin,evidence,offered:menu} = batch;
        const liveWindow = s.pair?.room.window_id ?? window;
        const same = origin === liveWindow;
        if (origin === this.window.id && steps.some(windowExpired)) this.window.expired = true;
        const outcome = batchOutcome(steps);
        if (batch.automatic) {
            const {reason,label} = batch.automatic;
            if (same && steps.some(step => step.state === 'failed') && menu[0]) this.window.autoRetryAt.set(JSON.stringify(menu[0]),performance.now()+1000);
            this.recordAutomatic(pair,reason,label+'，'+outcome,steps,corrections,label,origin,liveWindow,batch.evidence?.version);
            this.saveBudget();
            return;
        }
        this.setBatchFeedback(memory,{window:origin,steps},liveWindow);
        if (same && currentTurn()) {
            batch.priorFailures = this.window.failures;
            if (pending) pending.batch.priorFailures = batch.priorFailures;
            this.accountBatch(s.pair!,steps);
        } else this.saveBudget();
        if (choseWait(steps) && same && active()) {
            this.window.seenPrivateSeq = evidence?.privateSeq ?? '0';
            this.window.waitBasis = evidence?.waitBasis ?? '';
            // A failed auxiliary call does not give the seat new evidence or undo a successful wait.
            const progressed = steps.some(step => step.state === 'success' && step.tool !== 'wait' && !isNote(step.tool));
            if (evidence?.deadlineWake && !passive && !progressed && this.window.waitBasis === waitEvidence(s.pair!,s.history)) {
                this.window.finishAutomatically = 'wait';
                this.saveBudget(false);
            } else this.saveBudget(!listening && (this.window.followUpReserved || !passive || !evidence));
        }
        if (same && currentTurn() && steps.length && steps.every(step => isNote(step.tool))) {
            if (!passive && (evidence?.lateReply ?? deadline()-performance.now() <= RETRY_CUTOFF_MS)) {
                this.window.finishAutomatically = 'notes';
                this.saveBudget(false);
            } else if (roundOutcome(steps) !== 'failed') this.saveBudget(true);
        }
        this.status = outcome;
        const entry = decision?.entry ?? {kind:'restored',seat:pair.self.current_game!.seat,version:evidence?.version,window:origin};
        this.recordDecision(archive,memory,pair,{...entry,outcome,steps,priorFailures:batch.priorFailures,
            failures:afterRound(batch.priorFailures ?? 0,roundOutcome(steps))},{corrections,batch:pending?.batch ?? batch,notes:pending?.work});
    }
}

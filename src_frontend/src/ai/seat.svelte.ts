import { untrack } from 'svelte';
import { Session } from '../ui/session.svelte';
import { actionKey, allowed, canInterruptSpeech, sameStep, type StepRef } from '../protocol/actions.ts';
import { storedIdentity } from '../protocol/servers.ts';
import { compareSeq, localId, type Action, type Fields, type Pair } from '../protocol/messages.ts';
import { providers, type ToolCall } from './providers.ts';
import { modelConfig, type Profile } from './profiles.ts';
import { campaignEvidence, RecordingTimeout, type HistoryEntry, type Recordings } from '../storage/recordings.ts';
import { canUseBatch, chargeBatch, refundBatch, TOOL_BATCH_LIMIT } from '../storage/batches.ts';
import { batchOutcome, executeBatch, startBatch, stopsBatch, windowExpired, type StepResult, type BatchStep, type PendingBatch } from './batch.ts';
import { isNote, toolPolicy } from './tool-policy.ts';
import { actionsFor, automaticMove, decisionBasis, evidenceWaters, historyAtDecision, moveArgs, observation, recallPage, relevantChat, toolName, turnScope } from './turn.ts';
import { canDispatch, dispatchMargin, exhausted, hasBatchLimit, requestPurpose, toolGroup, MAX_WINDOW_REQUESTS, RETRY_CUTOFF_MS, type RequestBudget } from './budget.ts';
import { refreshMoveDeadlines, requestMove } from './scheduler.ts';
import { listeningDelay, observeListening } from './listening.ts';
import { GameMemory, WindowState } from './seat-state.ts';
import { pendingNoteSteps } from './notebook.ts';
import { afterRound, correctDecision, holdsPendingBatch, interruptedStep, mergeFeedback, noteFeedback, roundOutcome,
    type DecisionEntry, type Feedback, type Receipts, type StepCorrection } from './decision-feedback.ts';
import { isRecall, ownsSavedWrite, readCheckpoint, readFeedback, recoverProgress, restoreMemory, restoreWindow, saveCheckpoint, saveFeedback } from './decision-recovery.ts';

// Leave time both to dispatch a follow-up and to carry out its answer.
const WAIT_ACTION_RESERVE_MS = 2 * RETRY_CUTOFF_MS;

function isPrivateChat(action: Action) {
    return action.action === 'game_chat' && action.channel !== 'game';
}

function onlyFinishingActions(menu: Action[]) {
    return menu.length > 0 && menu.every(a => a.action === 'end_speech' || a.action === 'pass');
}

// A failed, pending or expired note cannot undo a successful wait for new evidence.
function choseWait(steps: BatchStep[]) {
    return steps.some(step => step.tool === 'wait' && step.state === 'success') &&
        !steps.some(step => !isNote(step.tool) && stopsBatch(step));
}

function sameOptions(offered:Action[], live:Action[]) {
    const keys = new Set(live.map(a => JSON.stringify(a)));
    return offered.length === keys.size && offered.every(a => keys.has(JSON.stringify(a)));
}

// A delayed echo of our own chat must not wake a seat that chose to wait for its peers.
function waitEvidence(pair: Pair, rows: HistoryEntry[]) {
    return decisionBasis(pair,rows.filter(r => r.event.event !== 'chat' || r.event.sender !== pair.self.user_id));
}

function hasApplied(pair: Pair, sequence: string) {
    const last = pair.self.current_game?.last_sequence;
    return last != null && BigInt(last) >= BigInt(sequence);
}

export class HostedSeat {
    readonly session: Session;
    profile: Profile;
    blocked = $state<'room'|'model'|null>(null);
    busy = $state(false);
    status = $state('待机');
    calls = $state(0);
    private targetRoom: string | null = null;
    private scope = '';
    private controller?: AbortController;
    private requestStarted = false;
    private executing = false;
    private pendingActions?: Action[];
    private changed?: () => void;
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
        this.controller?.abort();
        this.changed?.();
        if (!this.executing) this.controller = undefined;
        this.pendingActions = undefined;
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

    private signupComplete(pair: Pair) {
        return this.window.signupConfirmed || this.session.queue?.acceptedInWindow(pair,'sheriff_candidacy') ||
            pair.self.current_game!.submitted.some(row => row.action === 'sheriff_candidacy');
    }

    private menu(pair: Pair, batchId?: string): Action[] {
        // The handoff receipt can precede the snapshot which removes every old speaking option.
        if (this.window.speechEnded) return [];
        const rows = this.session.history;
        const board = pair.room.current_game!;
        if (board.phase === 'sheriff_signup' && this.signupComplete(pair)) return [];
        const received = rows.filter(row => relevantChat(pair,row.event));
        const available = actionsFor(pair);
        const passAwaitingBoard = this.window.passSequence !== undefined && !hasApplied(pair,this.window.passSequence);
        const skillPending = (a: Action) => {
            const submitted = this.window.submittedSkills.get(actionKey(a)) ?? pair.self.current_game!.submitted.find(row =>
                row.action === 'use_skill' && row.skill_instance_id === a.skill_instance_id);
            return !submitted || !allowed(pair,a,submitted);
        };
        const skills = available.filter(a => a.action === 'use_skill');
        const pendingSkill = skills.some(skillPending);
        const playable = available.filter(a => {
            const key = actionKey(a);
            // The server may reopen a remaining night skill after its original target leaves.
            if (this.window.consumed.has(key) && !(a.action === 'pass' && this.window.passSequence && !passAwaitingBoard && pendingSkill)) return false;
            if (a.action === 'use_skill' && (passAwaitingBoard || !skillPending(a))) return false;
            if (a.action === 'pass' && skills.length && !pendingSkill) return false;
            return true;
        });
        // A reserved follow-up can be rescheduled when the confirmed action changes the board.
        const onlyChat = playable.every(isPrivateChat);
        return playable.filter(a => {
            if (!isPrivateChat(a) || batchId) return true;
            const peers = received.filter(r => r.event.channel === a.channel && r.event.decision_id === a.decision_id);
            const last = peers.at(-1);
            if (last && (this.window.seenPrivateSeq === undefined ? last.live : compareSeq(last.event.seq,this.window.seenPrivateSeq)>0)) return true;
            // A successful line in a mixed batch must not silence a correction on this same channel.
            const tool = toolName(a);
            const failed = (step: BatchStep) => step.tool === tool && step.state === 'failed';
            if (this.memory.feedback?.window === pair.room.window_id && this.memory.feedback?.steps?.some(failed) ||
                this.memory.feedback?.corrections?.some(step => step.window === pair.room.window_id && failed(step))) return true;
            if (onlyChat && !this.window.followUpReserved && !this.window.replacement && this.window.toolBatches[toolGroup(tool)]?.length) return false;
            return !peers.some(r => !r.live) && (a.channel !== 'faction' || board.night_step === 'wolves');
        });
    }

    private waitForChange(until?: number) {
        return new Promise<void>(resolve => {
            const wake = () => { clearTimeout(timer); this.changed = undefined; resolve(); };
            const timer = until === undefined ? undefined : setTimeout(wake,Math.max(1,until-performance.now()));
            this.changed = wake;
        });
    }

    private reconcileWrite(pair: Pair) {
        const batch = this.window.pendingBatch;
        const canHandOff = this.window.attempts >= MAX_WINDOW_REQUESTS && batch &&
            batch.remaining[0]?.tool === 'speak' && (this.session.queue?.pendingState === 'unknown' ||
                batch.remaining.slice(1).every(call => call.tool === 'end_speak' || toolPolicy(call.tool).allowAfterWindow));
        this.session.queue?.reconcileObserved(pair,!!canHandOff);
    }

    private async submit(action: Action, args: Fields, turn: string, signal: AbortSignal,
        corrections: StepCorrection[], batch: PendingBatch, step: StepRef): Promise<StepResult> {
        const s = this.session;
        const key = actionKey(action);
        const independentHandoff = action.action === 'game_chat' && action.channel === 'game' &&
            batch.remaining.slice(1).every(call => call.tool === 'end_speak' || toolPolicy(call.tool).allowAfterWindow);
        const submission = s.queue?.submitTracked(action,args,step,independentHandoff || undefined);
        if (!submission) return {state:'failed',detail:'队列未接受本项行动'};
        batch.phase = 'wire';
        this.checkpoint(batch);
        const accepted = await submission.finished;
        // The old connection's clock cannot settle a pending write. Reconcile it on the restored feed.
        while (!accepted && !signal.aborted) {
            if (s.online && s.pair && !s.historyPending) this.reconcileWrite(s.pair);
            if (s.online && s.pair && (turnScope(s.pair) !== turn || !s.pair.room.running ||
                !s.historyPending && !s.queue?.hasPending)) break;
            await this.waitForChange();
        }
        const receipt = s.queue?.receiptFor(step) ?? submission.receipt();
        const wire = {commandId:receipt.id,sequence:receipt.sequence,protocolCheck:receipt.protocolCheck};
        if (receipt.lateReceipt) corrections.push({step,receipt:receipt.lateReceipt});
        if (receipt.state !== 'accepted') {
            if (!receipt.state || receipt.state === 'unknown' || receipt.state === 'checking') this.window.consumed.set(key,step);
            return {...wire,...interruptedStep(receipt.state,receipt.code,args)};
        }
        const sequence = receipt.sequence;
        batch.confirmed = {action,args,...wire};
        this.checkpoint(batch);
        await this.waitForInterruptBoard(action,sequence,turn,signal);
        return {...wire,state:'success',detail:'已受理'};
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
        entry:DecisionEntry, corrections:StepCorrection[] = [], automaticLabel?:string, batch?:PendingBatch) {
        const game = pair.room.game_id!, stream = pair.self.private_stream_id;
        const onError = () => { if (this.memory === memory) this.session.gap = true; };
        const key: [number,string] = batch?.decisionKey ?? [Date.now(),localId()];
        void archive?.decision(game,stream,entry,key).catch(onError);
        const correct = async (late:StepCorrection) => {
            const receipt = await late.receipt;
            if (!receipt) return;
            const sameWindow = this.memory === memory && this.window.id === entry.window;
            const closed = !sameWindow || this.window.speechEnded || this.window.expired || performance.now() >= (this.session.deadline ?? 0);
            const prior = memory.feedback ?? {window:this.window.id};
            const result = correctDecision(entry,prior,late.step,receipt,closed,batch,automaticLabel);
            if (!result) return;
            const {decision,feedback,resolved,steps,tail} = result;
            entry = decision;
            const work = tail && memory.notebook.write(tail,archive,game,stream);
            if (sameWindow && feedback.detail && feedback.detail !== prior.detail) {
                if (this.window.skipStatus === prior.detail) this.window.skipStatus = feedback.detail;
                if (this.status === prior.detail) this.status = feedback.detail;
            }
            this.setFeedback(memory,feedback,feedback.corrections);
            if (sameWindow) {
                if (windowExpired(resolved)) this.window.expired = true;
                const group = toolGroup(resolved.tool);
                if (receipt.state === 'accepted' && entry.kind !== 'automatic') this.chargeToolBatch(resolved.tool,late.step.batchId);
                if (receipt.state === 'failed' && !steps.some(step => toolGroup(step.tool) === group &&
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
            if (sameWindow || tail && this.memory === memory) this.saveBudget();
            void archive?.decision(game,stream,entry,key).catch(onError);
            if (tail && work) void this.finishPendingNotes(tail,work,archive,pair,memory,entry);
            if (sameWindow) this.update(this.session.pair);
        };
        for (const late of corrections) void correct(late);
    }

    private saveBudget(reserved = this.window.followUpReserved) {
        this.window.followUpReserved = reserved;
        saveCheckpoint(this.memory,this.window);
    }

    private checkpoint(batch:PendingBatch) {
        this.window.pendingBatch = batch;
        this.saveBudget();
    }

    private chargeToolBatch(tool: string, batchId: string) {
        if (hasBatchLimit(tool)) chargeBatch(this.window.toolBatches[toolGroup(tool)] ??= [],batchId);
    }

    private accountBatch(pair: Pair, steps: BatchStep[]) {
        this.window.history.rounds.set(steps[0].batchId!,roundOutcome(steps));
        // Only continuations of successful work can use a late model slot.
        const discussed = steps.some(step => step.state === 'success' &&
            (step.tool === 'faction_chat' || step.tool.startsWith('collaboration_chat_')));
        const followUp = discussed && this.menu(pair).some(a => a.action !== 'game_chat');
        this.saveBudget(!steps.some(stopsBatch) && (this.window.followUpReserved || followUp));
    }

    private rememberGameAction(pair: Pair, action: Action, args: Fields, sequence?: string) {
        const board = pair.room.current_game!;
        const key = actionKey(action);
        if (action.action === 'pass') this.window.passSequence = sequence;
        if (action.action === 'sheriff_candidacy' && board.phase === 'sheriff_signup') {
            this.window.signupConfirmed = true;
            this.saveBudget();
        } else if (action.action === 'use_skill') this.window.submittedSkills.set(key,args);
        else if (action.action !== 'game_chat') {
            this.window.consumed.set(key,undefined);
            if (action.action === 'end_speech' || (action.action === 'sheriff_candidacy' && board.speaker === pair.self.current_game!.seat))
                this.window.speechEnded = true;
        }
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
        this.checkpoint(batch);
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
        },corrections,label);
    }

    // Bound the time spent waiting for local I/O without cancelling an ongoing notebook write.
    private async withArchiveTime<T>(work: () => Promise<T>, active: () => boolean,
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

    private async finishPendingNotes(tail:PendingBatch, work:Promise<BatchStep[]>, archive:Recordings | null | undefined,
        pair:Pair, memory:GameMemory, entry:Fields & {window:string}, corrections:StepCorrection[] = []) {
        const steps = await work;
        const outcome = batchOutcome(steps), priorFailures = tail.priorFailures ?? 0;
        const result = roundOutcome(steps);
        void this.recordDecision(archive,memory,pair,{...entry,outcome,steps,priorFailures,failures:afterRound(priorFailures,result)},corrections,undefined,tail);
        if (this.memory !== memory || !memory.notebook.settle(tail)) return;
        const batchId = tail.remaining[0].batchId!;
        if (entry.window === this.window.id) this.window.history.correct(batchId,steps);
        const feedback = noteFeedback(memory.feedback ?? {window:this.window.id},entry.window,batchId,steps);
        this.setFeedback(memory,feedback,feedback.corrections);
        this.saveBudget();
    }

    private async recall(call:ToolCall, batch:PendingBatch, active:() => boolean): Promise<StepResult> {
        const s = this.session;
        const term = String(call.args.query).trim().slice(0,100) || 'chat';
        const last = this.window.recalled;
        const paging = term === '更早' || term === last?.query;
        if (!batch.recall && paging && !last?.next) return {state:'failed',detail:'没有更早的回查记录'};
        if (!active() || batch.window !== this.window.id) return {state:'expired',detail:'回查窗口已结束'};
        const batchId = call.batchId!;
        if (!canUseBatch(this.window.toolBatches.recall,batchId)) return {state:'failed',detail:'本窗已用完两批回查'};
        const source = s.pair!;
        const water = evidenceWaters(s.history);
        const high = (paired:string, delivered?:string) => delivered && compareSeq(delivered,paired)>0 ? delivered : paired;
        batch.recall ??= {query:paging ? last!.query : term,cursor:paging ? last?.next : undefined,
            public:high(source.room.public_seq,water.public),private:high(source.self.private_seq,water.private),version:source.room.version};
        // The frozen query is safe to repeat until the runner checkpoints the completed page.
        this.checkpoint(batch);
        const cut = batch.recall, query = cut.query;
        const id = /^窗口\s*(\d+)$/.exec(query)?.[1];
        // A lookup runs after inference. Freeze this seat's current evidence cut at the start of the step.
        const visible = s.history.filter(row => compareSeq(row.event.seq,cut[row.stream])<=0);
        const reader = s.client!;
        const frames = id || query === '警选' ? s.evidenceFrames.filter(frame =>
            (!id || frame.window === id) && BigInt(frame.version) <= BigInt(cut.version)) : undefined;
        const [look, archived] = await this.withArchiveTime(() => Promise.all([
            frames ? reader.recordings?.evidence(source,frames,id) : undefined,
            reader.history(source).catch(() => undefined),
        ]),active) ?? [];
        if (!active()) return s.historyPending && !reader.windowChanging && s.pair?.room.window_id === batch.window && performance.now() < (s.deadline ?? 0)
            ? {state:'failed',detail:'对局记录正在同步，请在同步后重新回查'} : {state:'expired',detail:'回查窗口已结束'};
        const known = (look?.frames ?? frames)?.filter(frame => compareSeq(frame.version,cut.version)<=0);
        const snapshots = query === '警选' && known ? campaignEvidence(known) : known;
        const gap = s.gap || !!s.recoveryError || !reader.recordings || !!look?.gap || !archived;
        const recalled = archived ? historyAtDecision(source,visible,archived) : visible;
        const page = recallPage(recalled.filter(row => compareSeq(row.event.seq,cut[row.stream])<=0),query,cut.cursor,snapshots,source.room.current_game!.participants);
        this.chargeToolBatch('recall',batchId);
        this.window.recalled = {query,...page,gap};
        this.window.followUpReserved = true;
        return {state:'success',detail:gap ? '已回查可见记录，历史有缺口' : '已回查本人历史',value:this.window.recalled};
    }

    private update(pair: Pair | null, _deadline = this.session.deadline, _historyLength?: number, _state?: string,
        historyPending = this.session.historyPending) {
        const s = this.session;
        this.changed?.();
        if (pair && s.online && pair.room.room_id !== this.targetRoom) this.blockWrongRoom();
        if (pair) s.queue?.releaseExpired(pair);
        if (!pair?.room.running || !pair.self.current_game || !s.client || !s.online || this.blocked === 'room') {
            if (!this.executing) this.cancel();
            return;
        }
        // Reconcile the in-flight command before dispatching another batch for this seat.
        if (this.executing) {
            if (!historyPending) {
                s.queue?.restore(pair,false,write => ownsSavedWrite(this.window.pendingBatch,write));
                this.reconcileWrite(pair);
            }
            return;
        }
        const turn = turnScope(pair);
        const endpoint = s.endpoint;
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
            if (newMemory) for (const tail of memory.notebook.pending) {
                const work = memory.notebook.write(tail,archive,game,stream);
                if (tail === this.window.pendingBatch) continue;
                void this.finishPendingNotes(tail,work,archive,pair,memory,
                    {kind:'restored',window:tail.window,version:tail.evidence?.version,seat:pair.self.current_game.seat});
            }
        }
        const memory = this.memory;
        if (!historyPending) {
            s.queue?.restore(pair,true,write => ownsSavedWrite(this.window.pendingBatch,write));
            this.reconcileWrite(pair);
        }
        if (!this.window.signupConfirmed && board.phase === 'sheriff_signup' && this.signupComplete(pair)) {
            this.window.signupConfirmed = true;
            this.saveBudget();
            if (!this.requestStarted && this.pendingActions?.some(a => a.action === 'sheriff_candidacy')) this.cancel();
        }
        const deadline = () => s.deadline ?? 0;
        const requestBudget = ():RequestBudget => ({count:this.window.attempts,failures:this.window.failures,listening:!!this.memory.listening,
            purpose:requestPurpose(this.window.attempts,this.window.failures,this.window.followUpReserved,this.window.replacement)});
        const budget = () => canDispatch(requestBudget(),deadline()-performance.now());
        const replace = () => {
            this.window.replacement = true;
            this.saveBudget(false);
        };
        const withinQuota = (a: Action, batchId?: string) => {
            const group = toolGroup(toolName(a));
            return !hasBatchLimit(group) || canUseBatch(this.window.toolBatches[group],batchId);
        };
        // An updated hand can remove the last choice while the model is queued or thinking.
        if (this.controller && !historyPending && !s.queue?.hasPending && !this.window.pendingBatch && performance.now() < deadline() &&
            onlyFinishingActions(this.menu(pair).filter(a => withinQuota(a)))) this.cancel();
        if (this.controller) {
            // Let the scheduler report an expired deadline. An uncharged retry can lose its budget earlier.
            if (!budget() && !this.requestStarted) {
                if (s.deadline !== null && s.deadline <= performance.now()) refreshMoveDeadlines();
                else this.controller.abort();
                return;
            }
            if (historyPending || this.requestStarted || !this.pendingActions ||
                sameOptions(this.pendingActions,actionsFor(pair))) { refreshMoveDeadlines(); return; }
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
        let menu = available.filter(a => withinQuota(a));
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
        const privateDiscussion = actionsFor(pair).some(a => a.channel === 'faction' || a.channel === 'collaboration');
        const rows = s.history;
        const newRejection = this.memory.feedback?.corrections?.some(step => step.window === window && step.state === 'failed' && !isNote(step.tool));
        const prior = memory.feedback;
        const waited = prior?.window === window && !prior.detail && choseWait(prior.steps ?? []);
        // A discarded answer still needs a decision on the current options, even without another public line.
        const continuation = this.window.replacement || this.window.followUpReserved || this.window.failures > 0 && !waited || newRejection;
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
                    // Show the current wait in the roster even when the last batch step saved a note.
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
        const basis = decisionBasis(pair,rows);
        const includedCorrections = this.memory.feedback?.corrections;
        const offered = actionsFor(pair);
        this.pendingActions = offered;
        this.requestStarted = false;
        const controller = this.controller = new AbortController();
        const client = s.client;
        const archive = client.recordings;
        const config = modelConfig(this.profile);
        const started = performance.now();
        const currentTurn = () => !this.window.expired && !controller.signal.aborted && s.online && (!this.blocked || !!restored?.batch.automatic) && !!s.pair?.room.running &&
            turnScope(s.pair) === turn && s.endpoint === endpoint &&
            s.client?.credentials?.recordingKey === identity && performance.now() < deadline();
        const active = () => currentTurn() && !s.historyPending;
        const waitForReplay = async () => {
            while (currentTurn() && s.historyPending) {
                this.status = '等待对局记录同步';
                await this.waitForChange(deadline());
            }
        };
        const dispatchable = () => {
            if (!active() || !budget() || s.queue?.hasPending || includedCorrections !== this.memory.feedback?.corrections) return false;
            if (!sameOptions(offered,actionsFor(s.pair!))) return false;
            return decisionBasis(s.pair!,s.history) === basis;
        };
        this.status = '排队';

        const infer = async () => {
            if (!dispatchable()) return;
            let history = rows;
            if (!this.window.followUpReserved && (!rows.length || client.recordingGap)) {
                try {
                    const archived = await this.withArchiveTime(() => client.history(pair),dispatchable,dispatchReserve);
                    if (archived) history = historyAtDecision(pair,rows,archived);
                } catch { /* Use delivered events. */ }
            }
            let input: string | null = null;
            let queuedMs: number | undefined;
            const hasFollowUpSlot = this.window.attempts+1 < MAX_WINDOW_REQUESTS;
            const delivered = evidenceWaters(history);
            if (!dispatchable()) return;
            const result = await requestMove({...config,kind:'decision'},deadline,controller.signal,remainingMs => {
                if (!dispatchable()) return null;
                const groups = new Set([...offered.map(a => toolGroup(toolName(a))).filter(hasBatchLimit),...Object.keys(this.window.toolBatches),'recall']);
                const batchesRemaining: Record<string,number | null> = Object.fromEntries([...groups].map(group =>
                    [group,TOOL_BATCH_LIMIT - (this.window.toolBatches[group]?.length ?? 0)]));
                batchesRemaining.notes = memory.notebook.offer(menu,window,!passive || hasFollowUpSlot);
                if (passive || privateDiscussion && hasFollowUpSlot) menu.push({action:'wait'});
                if (history.length && batchesRemaining.recall && hasFollowUpSlot) menu.push({action:'recall'});
                const last = this.window.recalled;
                input = observation(pair,menu,history,s.gap || !!s.recoveryError || !!last?.gap,remainingMs,last?.query ?? '',
                    this.memory.feedback,this.memory.reviewed,memory.notebook.notes,undefined,last,memory.notebook.status,batchesRemaining);
                return input;
            },() => {
                if (!dispatchable()) return false;
                const previousWater = this.memory.reviewed;
                const reserved = this.window.followUpReserved;
                const replacing = this.window.replacement;
                this.window.replacement = false;
                this.requestStarted = true;
                this.window.attempts++; this.calls++; this.memory.reviewed = delivered; this.status = '思考';
                // A handoff may cancel the Worker after fetch but before its acknowledgement.
                // Reserve the evidence with the request slot and refund both on confirmed expiry.
                if (listening) this.memory.listening = {...listening,pending:false,
                    lastSent:cooldown === 0 ? performance.timeOrigin+performance.now() : listening.lastSent};
                this.saveBudget(false);
                queuedMs = performance.now()-started;
                return () => {
                    this.calls--;
                    if (this.scope !== scope || this.controller !== controller) return;
                    this.window.replacement = replacing;
                    this.memory.listening = listening;
                    this.window.attempts--; this.memory.reviewed = previousWater; this.requestStarted = false;
                    this.saveBudget(reserved);
                };
            },permit,() => {
                if (cooldown === 0 && this.controller === controller && this.memory.listening) {
                    this.memory.listening.lastSent = performance.timeOrigin+performance.now();
                    this.saveBudget();
                }
                // A queued or cancelled request never delivered its prompt. A newer correction needs its own delivery.
                const feedback = this.memory.feedback;
                if (this.memory === memory && includedCorrections?.length && feedback?.corrections)
                    this.setFeedback(memory,feedback,feedback.corrections.filter(step => !includedCorrections.includes(step)));
            });
            // A queued job can time out before the scheduler asks for a model input.
            if (result === null || (input === null && (result.ok || result.reason !== 'timeout'))) return;
            const elapsedMs = performance.now()-started;
            const batchId = localId();
            const entry = {batchId,requestPurpose:permit.purpose,seat:pair.self.current_game!.seat,version:pair.room.version,window,publicSeq:delivered.public,privateSeq:delivered.private,
                model:config.model,provider:config.provider,reasoningEffort:config.reasoningEffort,promptVersion:38,input,
                queuedMs:queuedMs ?? elapsedMs,elapsedMs,result};
            const record = (outcome: string) => this.recordDecision(archive,memory,pair,{...entry,outcome});
            if (!result.ok && !currentTurn()) {
                const detail = result.detail;
                if (this.controller === controller && !controller.signal.aborted) {
                    this.status = detail;
                    this.setFeedback(memory,{window,detail});
                }
                void record(input === null ? detail : '已过期'); return;
            }
            if (!result.ok) {
                this.setFeedback(memory,{window,detail:result.detail});
                this.status = result.detail;
                this.window.history.rounds.set(batchId,'failed');
                this.saveBudget(false);
                this.configurationFailures = result.status === 400 || result.status === 422 ? this.configurationFailures+1 : 0;
                if ((queuedMs === undefined && result.reason !== 'timeout') || this.configurationFailures >= 2 || [401,402,403,404].includes(result.status ?? 0)) {
                    this.modelError = result.detail;
                    try { sessionStorage.setItem('lycan:model-error:'+this.profile.id,result.detail); } catch { /* Keep the in-memory fault. */ }
                    this.blocked = 'model';
                }
                void record(result.detail); return;
            }
            this.configurationFailures = 0;
            // A received reply belongs to this seat even if the next paired snapshot changes the window.
            const evidence = {version:pair.room.version,privateSeq:delivered.private ?? '0',waitBasis:waitEvidence(pair,history),
                deadlineWake:deadlineWake || undefined,lateReply:deadline()-performance.now() <= RETRY_CUTOFF_MS};
            const batch = startBatch(window,result.calls.map(call => ({...call,batchId})),menu,evidence);
            // A rehost and the original writer must settle the same recording even if both finish.
            batch.decisionKey = [Date.now(),batchId];
            this.executing = true;
            this.checkpoint(batch);
            if (s.historyPending) await waitForReplay();
            // Chat can continue during inference. Reconsider only a new or changed game action;
            // the executor still validates each selected step against the latest permissions and targets.
            if (currentTurn() && !sameOptions(offered,actionsFor(s.pair!)) &&
                canDispatch({...requestBudget(),purpose:'replacement'},deadline()-performance.now())) {
                replace();
                if (!batch.remaining.some(call => toolPolicy(call.tool).allowAfterWindow)) {
                    this.window.pendingBatch = undefined;
                    this.saveBudget();
                    void record('行动选项变化，重新评估'); return;
                }
                return {batch,entry,replaced:true};
            }
            return {batch,entry,replaced:false};
        };
        const run = async () => {
            const decision = restored ? undefined : await infer();
            if ((!restored && !decision) || controller !== this.controller) return;
            this.executing = true;
            this.status = '执行行动';
            const corrections:StepCorrection[] = restored?.late ? [restored.late] : [];
            let declaredStanding: boolean | undefined;
            const batch = restored?.batch ?? decision!.batch;
            const evidence = batch.evidence;
            const origin = batch.window;
            const batchId = (batch.remaining[0] ?? batch.completed[0]).batchId!;
            const remember = (action: Action, args: Fields, sequence?: string) => {
                if (!batch.automatic) this.chargeToolBatch(toolName(action),batchId);
                if (isPrivateChat(action)) {
                    this.window.seenPrivateSeq = evidence?.privateSeq ?? '0';
                } else {
                    if (action.action === 'sheriff_candidacy' && board.phase === 'sheriff_signup') declaredStanding = args.standing === true;
                    this.rememberGameAction(pair,action,args,sequence);
                }
            };
            batch.priorFailures ??= this.window.failures;
            const recovered = restored?.receipt;
            if (restored) {
                menu = batch.offered;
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
                        this.chargeToolBatch(batch.remaining[0].tool,batchId);
                    }
                }
            }
            const execute = async (call:ToolCall, progress:PendingBatch, action:Action): Promise<StepResult> => {
                const executor = toolPolicy(call.tool).executor;
                if (executor === 'recall') return this.recall(call,progress,active);
                if (executor === 'wait') return {state:'success',detail:'等待新事件'};
                const args = moveArgs(s.pair!,action,call.args);
                if (!args) {
                    // Reuse the model's validator when a paired snapshot changes the offered arguments.
                    const {parseToolInput,toolInput} = await import('./tool-input.ts');
                    const {error} = parseToolInput(toolInput(action),call.args);
                    return {state:'failed',detail:error ?? '行动权限已变更，请按最新可用工具重选'};
                }
                const outcome = await this.submit(action,args,turn,controller.signal,corrections,progress,
                    {batchId:call.batchId!,index:call.index});
                if (outcome.state === 'success') remember(action,args,outcome.sequence);
                else if (!batch.automatic && holdsPendingBatch(outcome)) this.chargeToolBatch(call.tool,batchId);
                return outcome;
            };
            const context = () => {
                const live = s.pair;
                const signup = live?.room.current_game?.phase === 'sheriff_signup' && this.signupComplete(live);
                return {window:live?.room.window_id ?? null,closed:!currentTurn() || this.window.speechEnded || decision?.replaced,replayPending:s.historyPending,
                    permissions:{live:live?.self.current_game ? this.menu(live,batchId).filter(a => batch.automatic || withinQuota(a,batchId)) : [],
                        signup:signup ? {standing:live.self.current_game!.submitted.find(r => r.action === 'sheriff_candidacy')?.standing ?? declaredStanding} : undefined,
                        passCompleted:this.window.submittedSkills.size > 0 && !this.window.consumed.has('pass')}};
            };
            let pending: {tail:PendingBatch; work:Promise<BatchStep[]>} | undefined;
            const finishNotes = async (tail:PendingBatch) => {
                // Only the wait is preemptible. The write continues against the original game's notebook.
                const work = memory.notebook.write(tail,archive,game,stream);
                this.saveBudget();
                const waiting = !passive && choseWait(tail.completed);
                const written = await this.withArchiveTime(()=>work,()=>origin === window && active() && !this.window.speechEnded &&
                    !this.window.replacement && (!waiting || evidence?.waitBasis === waitEvidence(s.pair!,s.history)),
                    waiting ? WAIT_ACTION_RESERVE_MS : RETRY_CUTOFF_MS);
                if (written) {
                    memory.notebook.settle(tail);
                    return written;
                }
                pending = {tail,work};
                return pendingNoteSteps(tail);
            };
            const steps = await executeBatch(batch,context,execute,progress => this.checkpoint(progress),waitForReplay,recovered,finishNotes);
            if (controller.signal.aborted) return;
            this.window.pendingBatch = undefined;
            const liveWindow = s.pair?.room.window_id ?? window;
            const same = origin === liveWindow;
            if (origin === this.window.id && steps.some(windowExpired)) this.window.expired = true;
            const failure = steps.find(stopsBatch);
            const outcome = batchOutcome(steps);
            if (batch.automatic) {
                const {reason,label} = batch.automatic;
                if (same && failure?.state === 'failed' && menu[0]) this.window.autoRetryAt.set(JSON.stringify(menu[0]),performance.now()+1000);
                this.recordAutomatic(pair,reason,label+'，'+outcome,steps,corrections,label,origin,liveWindow,batch.evidence?.version);
                this.saveBudget();
                return;
            }
            this.setBatchFeedback(memory,{window:origin,steps},liveWindow);
            if (same && currentTurn()) {
                batch.priorFailures = this.window.failures;
                this.accountBatch(s.pair!,steps);
            } else this.saveBudget();
            if (choseWait(steps) && same && active()) {
                this.window.seenPrivateSeq = evidence?.privateSeq ?? '0';
                this.window.waitBasis = evidence?.waitBasis ?? '';
                // A silent deadline already granted one action request. Do not immediately wake on the same wait again.
                if (evidence?.deadlineWake && !passive && this.window.waitBasis === waitEvidence(s.pair!,s.history) &&
                    steps.every(step => step.tool === 'wait' || isNote(step.tool))) {
                    this.window.finishAutomatically = 'wait';
                    this.saveBudget(false);
                } else this.saveBudget(!listening && (this.window.followUpReserved || !passive || !evidence));
            }
            if (same && currentTurn() && steps.length && steps.every(step => isNote(step.tool))) {
                if (!passive && (evidence?.lateReply ?? deadline()-performance.now() <= RETRY_CUTOFF_MS)) {
                    this.window.finishAutomatically = 'notes';
                    this.saveBudget(false);
                } else if (!failure) this.saveBudget(true);
            }
            this.status = outcome;
            const entry = decision?.entry ?? {kind:'restored',seat:pair.self.current_game!.seat,version:evidence?.version,window:origin};
            if (pending) {
                void this.finishPendingNotes(pending.tail,pending.work,archive,pair,memory,entry,corrections);
                return;
            }
            void this.recordDecision(archive,memory,pair,{...entry,outcome,steps,priorFailures:batch.priorFailures,
                failures:afterRound(batch.priorFailures,roundOutcome(steps))},corrections,undefined,batch);
        };
        void run().catch(() => {
            if (!controller.signal.aborted) {
                this.window.pendingBatch = undefined;
                this.status = '无法处理本席决策';
                this.setFeedback(memory,{window,detail:this.status});
                if (currentTurn()) { this.window.history.rounds.set(localId(),'failed'); this.saveBudget(); }
            }
        }).finally(() => {
            if (this.controller === controller) {
                this.executing = false; this.controller = undefined; this.pendingActions = undefined;
                if (this.status === '排队' || this.status === '思考')
                    this.status = (this.memory.feedback?.window === window ? this.memory.feedback.detail : undefined) ?? '待机';
                if (s.online) this.update(s.pair);
            }
        });
    }
}

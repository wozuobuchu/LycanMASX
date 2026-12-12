import { untrack } from 'svelte';
import { Session } from '../ui/session.svelte';
import { actionKey, allowed, canInterruptSpeech, sameStep, type LateReceipt, type State, type StepRef } from '../protocol/actions.ts';
import { storedIdentity } from '../protocol/servers.ts';
import { compareSeq, isId, localId, object, type Action, type Fields, type Pair } from '../protocol/messages.ts';
import { providers, type ToolCall } from './providers.ts';
import { modelConfig, type Profile } from './profiles.ts';
import { campaignEvidence, emptyNotebook, noteReceipt, remainingNoteBatches, MAX_NOTES, RecordingTimeout, type HistoryEntry, type Notebook, type Recordings } from '../storage/recordings.ts';
import { canUseBatch, chargeBatch, refundBatch, restoreBatchIds, TOOL_BATCH_LIMIT, type BatchIds } from '../storage/batches.ts';
import { executeBatch, startBatch, stopsBatch, type StepResult, type BatchStep, type ConfirmedAction, type PendingBatch } from './batch.ts';
import { actionsFor, automaticMove, decisionBasis, evidenceWaters, historyAtDecision, moveArgs, observation, recallPage, relevantChat, toolName, turnScope, type Waters } from './turn.ts';
import { canDispatch, dispatchMargin, exhausted, hasBatchLimit, requestPurpose, toolGroup, MAX_WINDOW_REQUESTS, RETRY_CUTOFF_MS, type RequestBudget } from './budget.ts';
import { refreshMoveDeadlines, requestMove } from './scheduler.ts';

type Receipts = {window:string; steps:BatchStep[]; automatic?:true; detail?:string; modelBeforeAutomatic?:DecisionFeedback};
type StepCorrection = {step:StepRef; receipt:Promise<Awaited<LateReceipt> | {state:'written'; noteId:number}>};
type DecisionFeedback = {window:string; steps?:BatchStep[]; detail?:string};
type CorrectedStep = BatchStep & {window:string};
type Feedback = DecisionFeedback & {automatic?:true; previousBatch?:Receipts; modelBeforeAutomatic?:DecisionFeedback; corrections?:CorrectedStep[]};
type Recall = ReturnType<typeof recallPage> & {query:string; gap:boolean};

function isRecall(value: unknown): value is Recall {
    return object(value) && typeof value.query === 'string' && typeof value.gap === 'boolean' && Array.isArray(value.entries) &&
        (value.snapshots === undefined || Array.isArray(value.snapshots)) &&
        (value.next === undefined || object(value.next) && Object.values(value.next).every(seq => seq === null || isId(seq)));
}

function isPendingBatch(value: unknown): value is PendingBatch {
    const call = (item: unknown) => object(item) && typeof item.id === 'string' && Number.isSafeInteger(item.index) &&
        typeof item.tool === 'string' && object(item.args);
    return object(value) && Array.isArray(value.completed) && Array.isArray(value.remaining) && (value.remaining.length > 0 || value.completed.length > 0) &&
        value.completed.every(step => call(step) && ['success','failed','unconfirmed','speech_ended','skipped','note_interrupted'].includes(step.state)) &&
        (value.priorFailures === undefined || Number.isSafeInteger(value.priorFailures) && Number(value.priorFailures) >= 0) &&
        (value.evidence === undefined || object(value.evidence) && isId(value.evidence.privateSeq) && typeof value.evidence.waitBasis === 'string' &&
            (value.evidence.version === undefined || isId(value.evidence.version))) &&
        value.remaining.every(call) && (value.confirmed === undefined || object(value.confirmed) &&
            object(value.confirmed.action) && typeof value.confirmed.action.action === 'string' && object(value.confirmed.args) &&
            (value.confirmed.sequence === undefined || isId(value.confirmed.sequence)));
}

// Leave time both to dispatch a follow-up and to carry out its answer.
const WAIT_ACTION_RESERVE_MS = 2 * RETRY_CUTOFF_MS;

function isNote(tool: string) {
    return tool === 'append_note' || tool === 'update_note';
}

function isPrivateChat(action: Action) {
    return action.action === 'game_chat' && action.channel !== 'game';
}

function onlyFinishingActions(menu: Action[]) {
    return menu.length > 0 && menu.every(a => a.action === 'end_speech' || a.action === 'pass');
}

function roundOutcome(steps: BatchStep[]) {
    if (steps.some(step => step.state === 'failed')) return 'failed';
    return steps.length > 0 && steps.every(step => step.state === 'success') ? 'success' : 'incomplete';
}

function afterRound(before: number, outcome: ReturnType<typeof roundOutcome>) {
    if (outcome === 'failed') return before+1;
    return outcome === 'success' ? 0 : before;
}

function verifyNote(step: StepRef, window: string, reading: Promise<Notebook | undefined>): StepCorrection {
    return {step,receipt:reading.then(book => {
        const proof = book && noteReceipt(book,window,step);
        return proof ? {state:'written',noteId:proof.noteId} : undefined;
    })};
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

function holdsPendingBatch(step: StepResult) {
    if (step.state !== 'unconfirmed' || !step.commandId) return false;
    // A reopened choice with an unused sequence costs no batch unless a late receipt proves acceptance.
    const last = step.protocolCheck?.lastSequence;
    return !(step.nextAction && isId(step.sequence) && (last === null || isId(last) && BigInt(last) < BigInt(step.sequence)));
}

function rejectedStep(code: string, args: Fields): StepResult {
    if (code !== 'invalid_target') return {state:'failed',detail:code};
    const submitted = Object.entries(args).filter(([field]) => ['target','targets','helpers'].includes(field))
        .map(([field,value]) => field+'='+JSON.stringify(value)).join('、');
    return {state:'failed',detail:'invalid_target：服务端拒绝本次目标（'+submitted+'），请按最新候选座号、人数和技能规则重新选择'};
}

function interruptedStep(state: State | undefined, code: string | undefined, args: Fields): StepResult {
    switch (state) {
        case 'failed': return rejectedStep(code ?? 'invalid_command',args);
        case 'signup_closed': return {state:'skipped',detail:'已保留原报名选择'};
        case 'speech_ended': return {state:'speech_ended',detail:'发言窗口已结束，交棒结果未确认'};
        case 'skill_reopened': return {state:'unconfirmed',detail:'原技能提交结果未确认',nextAction:'原选择已失效，请按当前可用行动重选'};
        case 'vote_reopened': return {state:'unconfirmed',detail:'原投票结果未确认',nextAction:'目标 '+args.target+' 号已失效，请按最新候选重新投票'};
        case 'action_invalidated': return {state:'unconfirmed',detail:'原行动结果未确认',nextAction:'原行动已失效，请按当前可用工具继续行动'};
        default: return {state:'unconfirmed',detail:code && code !== 'verification_closed' ? code : '未能确认本项结果'};
    }
}

function matchesCommand(call: ToolCall, command: ConfirmedAction) {
    if (call.tool !== toolName(command.action)) return false;
    const args = {...call.args};
    if ((command.action.action === 'decision' || command.action.action === 'use_skill') && args.targets === undefined)
        args.targets = [];
    return Object.keys(args).length === Object.keys(command.args).length &&
        Object.entries(args).every(([key,value]) => JSON.stringify(command.args[key]) === JSON.stringify(value));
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
    // Unconfirmed writes retain their step identity so a later rejection can reopen only that action.
    private consumed = new Map<string, StepRef | undefined>();
    private speechEnded = false;
    private submittedSkills = new Map<string,Fields>();
    private memoryScope = '';
    private reviewed: Waters = {};
    private notebook = emptyNotebook();
    private noteStatus = '加载中';
    private feedback?: Feedback;
    private recalled?: Recall;
    private toolBatches: Record<string,BatchIds> = {};
    private followUpReserved = false;
    private replacement = false;
    private waitBasis = '';
    private seenPrivateSeq?: string;
    private waitTimer?: ReturnType<typeof setTimeout>;
    private signupConfirmed = false;
    private passSequence?: string;
    private budgetWindow = '';
    private pendingBatch?: PendingBatch | 'automatic';
    private pendingBatchWindow?: string;
    private pendingAutomaticStep?: StepRef;
    private attempts = 0;
    private restoredFailures = 0;
    private readonly failureRounds = new Map<string,ReturnType<typeof roundOutcome>>();
    private get failures() {
        let count = this.restoredFailures;
        for (const outcome of this.failureRounds.values()) count = afterRound(count,outcome);
        return count;
    }
    private configurationFailures = 0;
    private modelError = '';
    private skipStatus = '';
    private autoRetryAt = new Map<string,number>();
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
            this.failureRounds.clear();
            this.restoredFailures = 0;
            this.saveBudget();
        }
        this.skipStatus = '';
        this.blocked = this.modelError ? 'model' : null;
    }
    private async loadNotes(archive: NonNullable<Session['client']>['recordings'], game: string, stream: string, scope: string) {
        this.noteStatus = '加载中';
        try {
            const book = await archive?.notebook(game,stream);
            if (!book) throw new Error();
            if (this.memoryScope === scope) { this.notebook = book; this.noteStatus = '就绪'; }
            return book;
        } catch {
            if (this.memoryScope === scope) this.noteStatus = '笔记读取失败，显示最后确认的版本';
        } finally {
            if (this.memoryScope === scope && this.session.online) this.update(this.session.pair);
        }
    }

    private signupComplete(pair: Pair) {
        return this.signupConfirmed || this.session.queue?.acceptedInWindow(pair,'sheriff_candidacy') ||
            pair.self.current_game!.submitted.some(row => row.action === 'sheriff_candidacy');
    }

    private menu(pair: Pair, batchId?: string): Action[] {
        // The handoff receipt can precede the snapshot which removes every old speaking option.
        if (this.speechEnded) return [];
        const rows = this.session.history;
        const board = pair.room.current_game!;
        if (board.phase === 'sheriff_signup' && this.signupComplete(pair)) return [];
        const received = rows.filter(row => relevantChat(pair,row.event));
        const available = actionsFor(pair);
        const passAwaitingBoard = this.passSequence !== undefined && !hasApplied(pair,this.passSequence);
        const skillPending = (a: Action) => {
            const submitted = this.submittedSkills.get(actionKey(a)) ?? pair.self.current_game!.submitted.find(row =>
                row.action === 'use_skill' && row.skill_instance_id === a.skill_instance_id);
            return !submitted || !allowed(pair,a,submitted);
        };
        const skills = available.filter(a => a.action === 'use_skill');
        const pendingSkill = skills.some(skillPending);
        const playable = available.filter(a => {
            const key = actionKey(a);
            // The server may reopen a remaining night skill after its original target leaves.
            if (this.consumed.has(key) && !(a.action === 'pass' && this.passSequence && !passAwaitingBoard && pendingSkill)) return false;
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
            if (last && (this.seenPrivateSeq === undefined ? last.live : compareSeq(last.event.seq,this.seenPrivateSeq)>0)) return true;
            // A successful line in a mixed batch must not silence a correction on this same channel.
            const tool = toolName(a);
            const failed = (step: BatchStep) => step.tool === tool && step.state === 'failed';
            if (this.feedback?.window === pair.room.window_id && this.feedback?.steps?.some(failed) ||
                this.feedback?.corrections?.some(step => step.window === pair.room.window_id && failed(step))) return true;
            if (onlyChat && !this.followUpReserved && !this.replacement && this.toolBatches[toolGroup(tool)]?.length) return false;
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
        const batch = this.pendingBatch;
        const canHandOff = this.attempts >= MAX_WINDOW_REQUESTS && batch && batch !== 'automatic' &&
            batch.remaining[0]?.tool === 'speak' && (this.session.queue?.pendingState === 'unknown' ||
                batch.remaining.slice(1).every(call => call.tool === 'end_speak'));
        this.session.queue?.reconcileObserved(pair,!!canHandOff);
    }

    private async submit(action: Action, args: Fields, turn: string, signal: AbortSignal,
        corrections: StepCorrection[], batch: PendingBatch, step: StepRef): Promise<StepResult> {
        const s = this.session;
        const key = actionKey(action);
        const independentHandoff = action.action === 'game_chat' && action.channel === 'game' &&
            batch.remaining.slice(1).every(call => call.tool === 'end_speak');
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
            if (!receipt.state || receipt.state === 'unknown' || receipt.state === 'checking') this.consumed.set(key,step);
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

    private setFeedback(scope: string, feedback: Feedback, corrections = this.feedback?.corrections) {
        if (this.memoryScope !== scope) return;
        // Transport failures on the next inference must not erase the preceding batch's receipts.
        if (!feedback.steps && !feedback.previousBatch && this.feedback) {
            const previous = this.feedback;
            const prior = previous.steps ? {window:previous.window,steps:previous.steps,automatic:previous.automatic,
                detail:previous.automatic ? previous.detail : undefined,modelBeforeAutomatic:previous.modelBeforeAutomatic} : previous.previousBatch;
            if (prior?.window === feedback.window) feedback.steps = prior.steps;
            else if (prior) feedback.previousBatch = prior;
            if (!feedback.automatic && feedback.window === previous.window) feedback.modelBeforeAutomatic = previous.modelBeforeAutomatic;
        }
        this.feedback = {...feedback,corrections:corrections?.length ? corrections : undefined};
        try { sessionStorage.setItem('lycan:batch:'+scope,JSON.stringify(this.feedback)); } catch { /* Keep the in-memory result. */ }
    }

    private setBatchFeedback(memory:string, batch:Receipts, currentWindow:string) {
        if (batch.window === currentWindow) this.setFeedback(memory,batch);
        else {
            const current = this.feedback?.window === currentWindow ? this.feedback : {window:currentWindow};
            this.setFeedback(memory,{...current,previousBatch:batch});
        }
    }

    private async recordDecision(archive: Recordings | null | undefined, memory: string, pair: Pair,
        entry: Fields & {window:string; outcome:string; steps?:BatchStep[]}, corrections: StepCorrection[] = [], automaticLabel?: string) {
        const game = pair.room.game_id!, stream = pair.self.private_stream_id;
        const onError = () => { if (this.memoryScope === memory) this.session.gap = true; };
        const key: [number,string] = [Date.now(),localId()];
        void archive?.decision(game,stream,entry,key,false).catch(onError);
        const correct = async (late:StepCorrection) => {
            const receipt = await late.receipt;
            if (!receipt || !entry.steps) return;
            const matches = (step: BatchStep) => step.batchId === late.step.batchId && step.index === late.step.index;
            const unresolved = entry.steps.find(step => matches(step) && (receipt.state === 'written' ?
                step.state === 'note_interrupted' : step.state === 'unconfirmed' || step.state === 'speech_ended'));
            if (!unresolved) return;
            const correction: StepResult = receipt.state === 'written' ? {state:'success',detail:'笔记已保存',value:{id:receipt.noteId}} :
                receipt.state === 'accepted' ? {state:'success',detail:'已受理'} : rejectedStep(receipt.code,unresolved.args);
            if (receipt.state !== 'written') correction.lateReceipt = {previous:unresolved.state,...receipt};
            const patch = (items: BatchStep[]) => items.map(step => matches(step) ? {...step,...correction} : step);
            const corrected = patch(entry.steps);
            const outcome = automaticLabel ? automaticLabel+'，'+correction.detail :
                (corrected.find(stopsBatch) ?? corrected.at(-1))!.detail;
            const correctedDetail = (detail?:string) => entry.kind === 'automatic' && detail === entry.reason+'，'+entry.outcome
                ? entry.reason+'，'+outcome : detail;
            let feedback = this.feedback;
            if (feedback?.steps?.some(matches)) {
                const detail = correctedDetail(feedback.detail);
                if (detail && detail !== feedback.detail && this.memoryScope === memory && this.budgetWindow === feedback.window) {
                    if (this.skipStatus === feedback.detail) this.skipStatus = detail;
                    if (this.status === feedback.detail) this.status = detail;
                }
                feedback = {...feedback,detail,steps:patch(feedback.steps)};
            } else if (feedback?.previousBatch?.steps.some(matches)) {
                const previous = feedback.previousBatch;
                feedback = {...feedback,previousBatch:{...previous,detail:correctedDetail(previous.detail),steps:patch(previous.steps)}};
            }
            if (this.memoryScope === memory) {
                feedback ??= {window:this.budgetWindow};
                const patchModel = (model?:DecisionFeedback) => model?.steps?.some(matches) ? {...model,steps:patch(model.steps)} : model;
                const previous = feedback.previousBatch;
                const notice = {...unresolved,...correction,window:entry.window};
                this.setFeedback(memory,{...feedback,modelBeforeAutomatic:patchModel(feedback.modelBeforeAutomatic),
                    previousBatch:previous && {...previous,modelBeforeAutomatic:patchModel(previous.modelBeforeAutomatic)}},
                    [...(feedback.corrections ?? []),notice]);
            }
            entry = {...entry,outcome,steps:corrected};
            const sameWindow = this.memoryScope === memory && this.budgetWindow === entry.window;
            if (sameWindow && receipt.state !== 'written') {
                const group = toolGroup(unresolved.tool);
                if (receipt.state === 'accepted' && entry.kind !== 'automatic') this.chargeToolBatch(unresolved.tool,late.step.batchId);
                if (receipt.state === 'failed' && !corrected.some(step => toolGroup(step.tool) === group &&
                    (step.state === 'success' || holdsPendingBatch(step)))) {
                    refundBatch(this.toolBatches[group],late.step.batchId);
                }
                for (const [key,owner] of this.consumed) {
                    if (sameStep(owner,late.step) && (receipt.state === 'failed' || key.startsWith('game_chat/')))
                        this.consumed.delete(key);
                }
            }
            if (typeof entry.priorFailures === 'number') {
                const result = roundOutcome(corrected);
                entry.failures = afterRound(entry.priorFailures,result);
                if (sameWindow && this.failureRounds.has(late.step.batchId)) {
                    // Recompute in request order even if later rounds finished before this receipt.
                    this.failureRounds.set(late.step.batchId,result);
                }
            }
            if (sameWindow) {
                this.saveBudget();
                this.update(this.session.pair);
            }
            await archive?.decision(game,stream,entry,key).catch(onError);
        };
        for (const late of corrections) void correct(late);
    }

    private saveBudget(reserved = this.followUpReserved) {
        this.followUpReserved = reserved;
        try {
            sessionStorage.setItem('lycan:requests:'+this.memoryScope,JSON.stringify({
                window:this.budgetWindow,count:this.attempts,failures:this.failures,signupConfirmed:this.signupConfirmed,
                toolBatches:this.toolBatches,
                continuation:reserved,replacement:this.replacement,recalled:this.recalled,waitBasis:this.waitBasis || undefined,seenPrivateSeq:this.seenPrivateSeq,
                pendingBatch:this.pendingBatch,pendingBatchWindow:this.pendingBatch ? this.pendingBatchWindow : undefined,
                pendingAutomaticStep:this.pendingBatch === 'automatic' ? this.pendingAutomaticStep : undefined,passSequence:this.passSequence,
            }));
        } catch { /* Use this seat's in-memory budget while storage is unavailable. */ }
    }

    private ownsSavedWrite(write: {action:Action; args:Fields; window?:string; step?:StepRef}) {
        const batch = this.pendingBatch;
        if (!batch) return !write.step;
        if (write.window !== this.pendingBatchWindow) return false;
        const first = batch !== 'automatic' ? batch.remaining[0] : undefined;
        const expected = first?.batchId ? {batchId:first.batchId,index:first.index} : batch === 'automatic' ? this.pendingAutomaticStep : undefined;
        if (write.step || expected) return sameStep(write.step,expected);
        return !first || matchesCommand(first,write);
    }

    private checkpoint(batch:PendingBatch) {
        this.pendingBatch = batch;
        this.pendingBatchWindow = batch.window;
        this.saveBudget();
    }

    /** Translate old host checkpoints and wire evidence into an input to the ordinary batch runner. */
    private recoverProgress(pair: Pair) {
        const saved = this.pendingBatch;
        const detached = this.session.queue?.takeRestoredWrite(pair);
        const write = detached && this.ownsSavedWrite(detached) ? detached : undefined;
        if (!saved && !write) return;
        const window = this.pendingBatchWindow ?? write?.window ?? this.budgetWindow;
        const batch:PendingBatch | undefined = saved && saved !== 'automatic' ? saved : write ? {
            remaining:[{id:write.id,index:0,tool:toolName(write.action),args:write.args,...write.step}],
            completed:[],offered:[write.action],automatic:saved === 'automatic' ? {reason:'自动行动',label:toolName(write.action)} : undefined,
        } : undefined;
        if (!batch) { this.pendingBatch = undefined; this.saveBudget(); return; }
        batch.window = window;
        const first = batch.remaining[0];
        const batchId = first?.batchId ?? batch.completed[0]?.batchId ?? localId();
        for (const call of [...batch.completed,...batch.remaining]) call.batchId ??= batchId;
        // Older checkpoints charged at lookup start. Keep that slot only if this batch already returned a page.
        const recall = this.toolBatches.recall;
        const legacySlot = recall?.indexOf(null) ?? -1;
        const recalled = batch.completed.some(step => step.tool === 'recall' && step.state === 'success');
        if (window === this.budgetWindow && legacySlot >= 0 && !recall.includes(batchId) &&
            (batch.phase === 'recall' || recalled))
            recall[legacySlot] = batchId;
        if (window === this.budgetWindow && batch.phase === 'recall' && !recalled) refundBatch(recall,batchId);
        const confirmed = write ? (write.state === 'accepted' ? {...write,commandId:write.id} : undefined) :
            first && batch.confirmed && matchesCommand(first,batch.confirmed) ? batch.confirmed : undefined;
        if (write && window === this.budgetWindow && (!write.state || write.state === 'unknown' || write.state === 'checking'))
            this.consumed.set(actionKey(write.action),write.step);
        let receipt:StepResult | undefined;
        if (first && (write || confirmed || !batch.phase || batch.phase === 'wire')) {
            receipt = {...(confirmed ? {state:'success' as const,detail:'已受理'} : interruptedStep(write?.state,write?.code,first.args)),
                commandId:write?.id ?? confirmed?.commandId,sequence:write?.sequence ?? confirmed?.sequence,
                protocolCheck:write?.protocolCheck ?? confirmed?.protocolCheck};
        }
        const late = first && write?.lateReceipt ? {step:{batchId,index:first.index},receipt:write.lateReceipt} : undefined;
        return {batch,receipt,confirmed,late};
    }

    private chargeToolBatch(tool: string, batchId: string) {
        if (hasBatchLimit(tool)) chargeBatch(this.toolBatches[toolGroup(tool)] ??= [],batchId);
    }

    private accountBatch(pair: Pair, steps: BatchStep[]) {
        this.failureRounds.set(steps[0].batchId!,roundOutcome(steps));
        // Only continuations of successful work can use a late model slot.
        const discussed = steps.some(step => step.state === 'success' &&
            (step.tool === 'faction_chat' || step.tool.startsWith('collaboration_chat_')));
        const followUp = discussed && this.menu(pair).some(a => a.action !== 'game_chat');
        this.saveBudget(!steps.some(stopsBatch) && (this.followUpReserved || followUp));
    }

    private rememberGameAction(pair: Pair, action: Action, args: Fields, sequence?: string) {
        const board = pair.room.current_game!;
        const key = actionKey(action);
        if (action.action === 'pass') this.passSequence = sequence;
        if (action.action === 'sheriff_candidacy' && board.phase === 'sheriff_signup') {
            this.signupConfirmed = true;
            this.saveBudget();
        } else if (action.action === 'use_skill') this.submittedSkills.set(key,args);
        else if (action.action !== 'game_chat') {
            this.consumed.set(key,undefined);
            if (action.action === 'end_speech' || (action.action === 'sheriff_candidacy' && board.speaker === pair.self.current_game!.seat))
                this.speechEnded = true;
        }
    }

    private skipRemaining(pair: Pair, reason: string, menu = this.menu(pair)) {
        const s = this.session;
        const window = pair.room.window_id!;
        // Try independent obligations immediately. Give a rejected command time to receive updated permissions.
        const now = performance.now();
        let next = Infinity;
        const move = automaticMove(pair,menu.filter(action => {
            const retry = this.autoRetryAt.get(JSON.stringify(action));
            if (retry === undefined || retry <= now) return true;
            next = Math.min(next,retry);
            return false;
        }));
        if (!move && next < (s.deadline ?? 0)) this.waitTimer = setTimeout(() => this.update(s.pair),Math.ceil(next-now));
        if (!move && this.skipStatus) { this.status = this.skipStatus; return; }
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
        const memory = this.memoryScope;
        const prior = this.feedback;
        const modelBeforeAutomatic = prior?.window === window ?
            prior.automatic ? prior.modelBeforeAutomatic : {window,steps:prior.steps,detail:prior.detail} : undefined;
        if (window === currentWindow) {
            this.status = this.skipStatus = reason+'，'+outcome;
            this.setFeedback(memory,{window,automatic:true,detail:this.status,steps:steps.length ? steps : undefined,modelBeforeAutomatic});
        } else this.setBatchFeedback(memory,{window,steps,automatic:true,detail:reason+'，'+outcome,modelBeforeAutomatic},currentWindow);
        void this.recordDecision(this.session.client?.recordings,memory,pair,{
            kind:'automatic',seat:pair.self.current_game!.seat,version,window,reason,outcome,steps,
        },corrections,label);
    }

    // Local I/O may outlive the batch. A write must recheck its permit just before issuing the put.
    private async withArchiveTime<T>(work: (permitted: () => boolean) => Promise<T>, active: () => boolean,
        reserveMs = RETRY_CUTOFF_MS): Promise<T | undefined> {
        const timeForArchive = () => (this.session.deadline ?? 0) - performance.now() - reserveMs;
        let open = true;
        const permitted = () => open && active() && timeForArchive() > 0;
        if (!permitted()) return;
        let timer: ReturnType<typeof setTimeout> | undefined;
        let refresh: (() => void) | undefined;
        const interrupted = new Promise<undefined>(resolve => {
            refresh = function refreshDeadline() {
                clearTimeout(timer);
                const delay = timeForArchive();
                if (!active() || delay <= 0) { open = false; resolve(undefined); }
                else timer = setTimeout(refreshDeadline,Math.ceil(delay));
            };
            this.changed = refresh;
            refresh();
        });
        try { return await Promise.race([work(permitted),interrupted]); }
        catch (e) { if (permitted() && !(e instanceof RecordingTimeout)) throw e; }
        finally {
            open = false; clearTimeout(timer);
            if (this.changed === refresh) this.changed = undefined;
        }
    }

    private async writeNote(call:ToolCall, batch:PendingBatch, game:string, stream:string, active:() => boolean, corrections:StepCorrection[]): Promise<StepResult> {
        const archive = this.session.client?.recordings ?? null, memory = this.memoryScope;
        try {
            if (!archive) throw new Error('笔记存储不可用');
            const step = {batchId:call.batchId!,index:call.index};
            batch.phase = 'note';
            batch.noteVersion ??= this.notebook.version;
            this.checkpoint(batch);
            let startedWrite = false;
            const saved = await this.withArchiveTime(permitted => {
                startedWrite = true;
                return archive.writeNote(game,stream,batch.window!,batch.noteVersion!,String(call.args.text),
                    call.tool === 'update_note' ? Number(call.args.note_id) : undefined,permitted,step);
            },active);
            if (!saved) {
                // A put issued before interruption may have committed. Read back its authoritative version.
                if (!startedWrite) return {state:'note_interrupted',detail:'已为游戏行动预留时间，跳过笔记'};
                corrections.push(verifyNote(step,batch.window!,this.loadNotes(archive,game,stream,memory)));
                return {state:'note_interrupted',detail:'笔记保存结果待核对，已结束等待'};
            }
            this.notebook = saved;
            return {state:'success',detail:'笔记已保存',value:{id:noteReceipt(saved,batch.window!,step)!.noteId}};
        } catch (e) {
            const detail = e instanceof Error ? e.message : '笔记写入失败';
            if (detail.includes('版本已更新')) void this.loadNotes(archive,game,stream,memory);
            else if (!detail.startsWith('本窗') && !detail.startsWith('笔记已满'))
                this.noteStatus = '笔记写入失败，显示最后确认的版本';
            return {state:'failed',detail};
        }
    }

    private async recall(call:ToolCall, batch:PendingBatch, active:() => boolean): Promise<StepResult> {
        const s = this.session;
        const term = String(call.args.query).trim().slice(0,100) || 'chat';
        const last = this.recalled;
        const paging = term === '更早' || term === last?.query;
        if (!batch.recall && paging && !last?.next) return {state:'failed',detail:'没有更早的回查记录'};
        if (!active() || batch.window !== this.budgetWindow) return {state:'failed',detail:'回查窗口已结束'};
        const batchId = call.batchId!;
        if (!canUseBatch(this.toolBatches.recall,batchId)) return {state:'failed',detail:'本窗已用完两批回查'};
        const source = s.pair!;
        const water = evidenceWaters(s.history);
        const high = (paired:string, delivered?:string) => delivered && compareSeq(delivered,paired)>0 ? delivered : paired;
        batch.recall ??= {query:paging ? last!.query : term,cursor:paging ? last?.next : undefined,
            public:high(source.room.public_seq,water.public),private:high(source.self.private_seq,water.private),version:source.room.version};
        // The frozen query is safe to repeat until the runner checkpoints the completed page.
        batch.phase = 'ready';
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
        if (!active()) return {state:'failed',detail:s.historyPending && s.pair?.room.window_id === batch.window
            ? '对局记录正在同步，请在同步后重新回查' : '回查窗口已结束'};
        const known = (look?.frames ?? frames)?.filter(frame => compareSeq(frame.version,cut.version)<=0);
        const snapshots = query === '警选' && known ? campaignEvidence(known) : known;
        const gap = s.gap || !!s.recoveryError || !reader.recordings || !!look?.gap || !archived;
        const recalled = archived ? historyAtDecision(source,visible,archived) : visible;
        const page = recallPage(recalled.filter(row => compareSeq(row.event.seq,cut[row.stream])<=0),query,cut.cursor,snapshots,source.room.current_game!.participants);
        this.chargeToolBatch('recall',batchId);
        this.recalled = {query,...page,gap};
        this.followUpReserved = true;
        return {state:'success',detail:gap ? '已回查可见记录，历史有缺口' : '已回查本人历史',value:this.recalled};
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
                s.queue?.restore(pair,false,write => this.ownsSavedWrite(write));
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
        const memory = JSON.stringify([s.endpoint,identity,pair.self.user_id,pair.room.room_id,game,stream]);
        const board = pair.room.current_game!;
        if (memory !== this.memoryScope) {
            this.memoryScope = memory; this.reviewed = {}; this.notebook = emptyNotebook();
            try { this.feedback = JSON.parse(sessionStorage.getItem('lycan:batch:'+memory) ?? 'null') ?? undefined; }
            catch { this.feedback = undefined; }
            void this.loadNotes(s.client.recordings,game,stream,memory);
        }
        const window = pair.room.window_id!;
        if (scope !== this.scope) {
            this.cancel(); this.scope = scope;
            this.speechEnded = false;
            this.waitBasis = this.skipStatus = ''; this.recalled = undefined; this.pendingBatch = undefined;
            this.toolBatches = {};
            this.seenPrivateSeq = this.pendingBatchWindow = undefined;
            this.pendingAutomaticStep = undefined;
            this.replacement = this.followUpReserved = this.signupConfirmed = false;
            this.budgetWindow = window; this.passSequence = undefined; this.restoredFailures = 0; this.failureRounds.clear(); this.autoRetryAt.clear();
            this.consumed.clear(); this.submittedSkills.clear(); this.attempts = 0;
            try {
                const saved = JSON.parse(sessionStorage.getItem('lycan:requests:'+memory) ?? 'null');
                if (isId(saved?.window) && (saved.pendingBatch === 'automatic' || isPendingBatch(saved.pendingBatch))) {
                    this.pendingBatch = saved.pendingBatch;
                    if (typeof saved.pendingAutomaticStep?.batchId === 'string' && saved.pendingAutomaticStep.index === 0)
                        this.pendingAutomaticStep = saved.pendingAutomaticStep;
                    this.pendingBatchWindow = isId(saved.pendingBatchWindow) ? saved.pendingBatchWindow : saved.window;
                    if (this.pendingBatch && this.pendingBatch !== 'automatic' && this.pendingBatchWindow === saved.window &&
                        Number.isSafeInteger(saved.failures) && saved.failures >= 0) this.pendingBatch.priorFailures = saved.failures;
                }
                if (saved?.window === window && Number.isSafeInteger(saved.count) && saved.count >= 0) {
                    this.attempts = saved.count;
                    if (object(saved.toolBatches))
                        this.toolBatches = Object.fromEntries(Object.entries(saved.toolBatches)
                            .filter(([group]) => hasBatchLimit(group)).map(([group,ids]) => [group,restoreBatchIds(ids)]));
                    else {
                        this.toolBatches.recall = restoreBatchIds(saved.recallBatches,this.attempts);
                        const prior = this.feedback?.window === window && !this.feedback.automatic ? this.feedback.steps : [];
                        for (const step of prior ?? []) {
                            if (step.state === 'success' && step.batchId && step.tool !== 'recall' && !isNote(step.tool))
                                this.chargeToolBatch(step.tool,step.batchId);
                        }
                    }
                    this.replacement = saved.replacement === true;
                    if (Number.isSafeInteger(saved.failures) && saved.failures >= 0) this.restoredFailures = saved.failures;
                    this.signupConfirmed = saved.signupConfirmed === true;
                    if (isId(saved.passSequence)) { this.passSequence = saved.passSequence; this.consumed.set('pass',undefined); }
                    if (typeof saved.waitBasis === 'string') this.waitBasis = saved.waitBasis;
                    if (isId(saved.seenPrivateSeq)) this.seenPrivateSeq = saved.seenPrivateSeq;
                    else if (this.waitBasis) this.seenPrivateSeq = '0';
                    // Earlier budgets stored the last recall only in the same window's batch receipt.
                    const prior = this.feedback?.window === window ? this.feedback.steps : undefined;
                    this.followUpReserved = saved.continuation === true || saved.continuation === undefined && saved.reserved === true &&
                        !!prior?.length && !prior.some(stopsBatch) && prior.some(step => isNote(step.tool) || step.tool === 'recall' ||
                            step.tool === 'wait' || step.tool === 'faction_chat' || step.tool.startsWith('collaboration_chat_'));
                    const recall = saved.recalled ?? prior?.slice().reverse().find(step => step.tool === 'recall' && step.state === 'success')?.value;
                    if (isRecall(recall)) this.recalled = recall;
                }
            } catch { /* Storage is optional while this page remains open. */ }
            if (!['加载中','就绪'].includes(this.noteStatus)) void this.loadNotes(s.client.recordings,game,stream,memory);
        }
        if (!historyPending) {
            s.queue?.restore(pair,true,write => this.ownsSavedWrite(write));
            this.reconcileWrite(pair);
        }
        if (!this.signupConfirmed && board.phase === 'sheriff_signup' && this.signupComplete(pair)) {
            this.signupConfirmed = true;
            this.saveBudget();
            if (!this.requestStarted && this.pendingActions?.some(a => a.action === 'sheriff_candidacy')) this.cancel();
        }
        const deadline = () => s.deadline ?? 0;
        const requestBudget = ():RequestBudget => ({count:this.attempts,failures:this.failures,
            purpose:requestPurpose(this.attempts,this.failures,this.followUpReserved,this.replacement)});
        const budget = () => canDispatch(requestBudget(),deadline()-performance.now());
        const replace = () => {
            this.replacement = true;
            this.saveBudget(false);
        };
        const withinQuota = (a: Action, batchId?: string) => {
            const group = toolGroup(toolName(a));
            return !hasBatchLimit(group) || canUseBatch(this.toolBatches[group],batchId);
        };
        // An updated hand can remove the last choice while the model is queued or thinking.
        if (this.controller && !historyPending && !s.queue?.hasPending && !this.pendingBatch && performance.now() < deadline() &&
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
        const restored = this.recoverProgress(pair);
        if (s.queue?.takeReopenedAction(pair)) replace();
        const permit = requestBudget();
        const skipReason = this.blocked === 'model' ? '模型停用（'+this.modelError+'）' : exhausted(permit);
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
            if (!passive && this.attempts === MAX_WINDOW_REQUESTS - 1) menu = menu.filter(a => !isPrivateChat(a));
            if (onlyFinishingActions(menu)) {
                if (performance.now() < s.deadline) this.skipRemaining(pair,'本窗只剩结束行动',menu);
                return;
            }
            if (!budget()) return;
        }
        const privateDiscussion = actionsFor(pair).some(a => a.channel === 'faction' || a.channel === 'collaboration');
        const rows = s.history;
        const observed = waitEvidence(pair,rows);
        // An ordinary retry needs time to start its Worker before the eight-second cutoff.
        const dispatchReserve = RETRY_CUTOFF_MS + dispatchMargin(permit);
        if (!restored) {
            const newRejection = this.feedback?.corrections?.some(step => step.window === window && step.state === 'failed');
            if (this.waitBasis === observed && !newRejection) {
                if (passive) { this.status = '等待新事件'; return; }
                const delay = deadline() - performance.now() - WAIT_ACTION_RESERVE_MS;
                if (delay > 0) {
                    this.waitTimer = setTimeout(() => this.update(s.pair),Math.ceil(delay));
                    return;
                }
            }
            if (this.noteStatus === '加载中') {
                const delay = deadline() - performance.now() - dispatchReserve;
                if (delay > 0) {
                    this.status = '等待读取笔记';
                    this.waitTimer = setTimeout(() => this.update(s.pair),Math.ceil(delay));
                    return;
                }
            }
        }
        this.waitBasis = '';
        const basis = decisionBasis(pair,rows);
        const includedCorrections = this.feedback?.corrections;
        const offered = actionsFor(pair);
        this.pendingActions = offered;
        this.requestStarted = false;
        const controller = this.controller = new AbortController();
        const client = s.client;
        const archive = client.recordings;
        const config = modelConfig(this.profile);
        const started = performance.now();
        const currentTurn = () => !controller.signal.aborted && s.online && (!this.blocked || !!restored?.batch.automatic) && !!s.pair?.room.running &&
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
            if (!active() || !budget() || s.queue?.hasPending || includedCorrections !== this.feedback?.corrections) return false;
            if (!sameOptions(offered,actionsFor(s.pair!))) return false;
            return decisionBasis(s.pair!,s.history) === basis;
        };
        this.status = '排队';

        const infer = async () => {
            if (!dispatchable()) return;
            let history = rows;
            if (!this.followUpReserved && (!rows.length || client.recordingGap)) {
                try {
                    const archived = await this.withArchiveTime(() => client.history(pair),dispatchable,dispatchReserve);
                    if (archived) history = historyAtDecision(pair,rows,archived);
                } catch { /* Use delivered events. */ }
            }
            let input: string | null = null;
            let queuedMs: number | undefined;
            const canFollowUp = (remaining: number) => canDispatch({purpose:'followup',count:this.attempts+1,failures:0},remaining);
            const canWait = (remaining: number) => passive ||
                (privateDiscussion && remaining > WAIT_ACTION_RESERVE_MS && canFollowUp(remaining));
            const delivered = evidenceWaters(history);
            if (!dispatchable()) return;
            const result = await requestMove({...config,kind:'decision'},deadline,controller.signal,remainingMs => {
                if (!dispatchable()) return null;
                const book = this.notebook;
                const groups = new Set([...offered.map(a => toolGroup(toolName(a))).filter(hasBatchLimit),...Object.keys(this.toolBatches),'recall']);
                const batchesRemaining: Record<string,number | null> = Object.fromEntries([...groups].map(group =>
                    [group,TOOL_BATCH_LIMIT - (this.toolBatches[group]?.length ?? 0)]));
                batchesRemaining.notes = this.noteStatus === '就绪' ? remainingNoteBatches(book,window) : null;
                if (canFollowUp(remainingMs) && batchesRemaining.notes !== null && batchesRemaining.notes > 0) {
                    if (book.notes.length < MAX_NOTES) menu.push({action:'append_note'});
                    if (book.notes.length) menu.push({action:'update_note'});
                }
                if (canWait(remainingMs)) menu.push({action:'wait'});
                if (history.length && batchesRemaining.recall && canFollowUp(remainingMs)) menu.push({action:'recall'});
                const last = this.recalled;
                input = observation(pair,menu,history,s.gap || !!s.recoveryError || !!last?.gap,remainingMs,last?.query ?? '',
                    this.feedback,this.reviewed,book.notes,undefined,last,this.noteStatus,batchesRemaining);
                const needsFollowUp = menu.some(a => a.action === 'recall' || isNote(a.action));
                const activeWait = !passive && menu.some(a => a.action === 'wait');
                return {input,toolMarginMs:activeWait ? WAIT_ACTION_RESERVE_MS : needsFollowUp ? RETRY_CUTOFF_MS : 0};
            },() => {
                if (!dispatchable()) return false;
                const previousWater = this.reviewed;
                const reserved = this.followUpReserved;
                const replacing = this.replacement;
                this.replacement = false;
                this.requestStarted = true;
                this.attempts++; this.calls++; this.reviewed = delivered; this.status = '思考';
                this.saveBudget(false);
                queuedMs = performance.now()-started;
                return () => {
                    this.calls--;
                    if (this.scope !== scope || this.controller !== controller) return;
                    this.replacement = replacing;
                    this.attempts--; this.reviewed = previousWater; this.requestStarted = false;
                    this.saveBudget(reserved);
                };
            },permit,() => {
                // A queued or cancelled request never delivered its prompt. A newer correction needs its own delivery.
                const feedback = this.feedback;
                if (this.memoryScope === memory && includedCorrections?.length && feedback?.corrections)
                    this.setFeedback(memory,feedback,feedback.corrections.filter(step => !includedCorrections.includes(step)));
            });
            // A queued job can time out before the scheduler asks for a model input.
            if (result === null || (input === null && (result.ok || result.reason !== 'timeout'))) return;
            const elapsedMs = performance.now()-started;
            const batchId = localId();
            const entry = {batchId,requestPurpose:permit.purpose,seat:pair.self.current_game!.seat,version:pair.room.version,window,publicSeq:delivered.public,privateSeq:delivered.private,
                model:config.model,provider:config.provider,reasoningEffort:config.reasoningEffort,promptVersion:33,input,
                queuedMs:queuedMs ?? elapsedMs,elapsedMs,result};
            const record = (outcome: string) => this.recordDecision(archive,memory,pair,{...entry,outcome});
            // Keep a paid reply until paired permissions return. Failed inferences still count during replay.
            if (result.ok && s.historyPending) await waitForReplay();
            if (!currentTurn()) {
                const detail = result.ok ? '原行动窗口已失效，未执行' : result.detail;
                if (this.controller === controller && !controller.signal.aborted) {
                    this.status = detail;
                    this.setFeedback(memory,{window,detail});
                }
                void record(input === null ? detail : '已过期'); return;
            }
            if (!result.ok) {
                this.setFeedback(memory,{window,detail:result.detail});
                this.status = result.detail;
                this.failureRounds.set(batchId,'failed');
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
            // Chat can continue during inference. Reconsider only a new or changed game action;
            // the executor still validates each selected step against the latest permissions and targets.
            if (!sameOptions(offered,actionsFor(s.pair!)) &&
                canDispatch({...requestBudget(),purpose:'replacement'},deadline()-performance.now())) {
                replace();
                void record('行动选项变化，重新评估'); return;
            }
            return {calls:result.calls.map(call => ({...call,batchId})),entry,evidence:{version:pair.room.version,privateSeq:delivered.private ?? '0',waitBasis:waitEvidence(pair,history)}};
        };
        const run = async () => {
            const decision = restored ? undefined : await infer();
            if ((!restored && !decision) || controller !== this.controller) return;
            this.executing = true;
            this.status = '执行行动';
            const corrections:StepCorrection[] = restored?.late ? [restored.late] : [];
            let declaredStanding: boolean | undefined;
            const evidence = restored ? restored.batch.evidence : decision!.evidence;
            const batch = restored?.batch ?? startBatch(window,decision!.calls,menu,evidence);
            const origin = batch.window!;
            const batchId = (batch.remaining[0] ?? batch.completed[0]).batchId!;
            const remember = (action: Action, args: Fields, sequence?: string) => {
                if (!batch.automatic) this.chargeToolBatch(toolName(action),batchId);
                if (isPrivateChat(action)) {
                    this.seenPrivateSeq = evidence?.privateSeq ?? '0';
                } else {
                    if (action.action === 'sheriff_candidacy' && board.phase === 'sheriff_signup') declaredStanding = args.standing === true;
                    this.rememberGameAction(pair,action,args,sequence);
                }
            };
            batch.priorFailures ??= this.failures;
            let recovered = restored?.receipt;
            if (restored) {
                menu = batch.offered ??= [...actionsFor(pair),{action:'wait'},{action:'pass'}];
                if (origin === window) {
                    for (const step of batch.completed) {
                        if (step.state !== 'success') continue;
                        if (step.tool === 'recall' && isRecall(step.value)) this.recalled = step.value;
                        const action = menu.find(a => toolName(a) === step.tool);
                        if (action && !isNote(step.tool) && !['wait','recall'].includes(step.tool)) remember(action,step.args,step.sequence);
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
                const first = batch.remaining[0];
                if (first && isNote(first.tool) && archive && (batch.phase === 'note' || this.noteStatus === '加载中')) {
                    const step = {batchId:first.batchId!,index:first.index};
                    const reading = archive.notebook(game,stream).catch(() => undefined);
                    const book = await this.withArchiveTime(() => reading,active);
                    const prior = noteReceipt(book ?? this.notebook,origin,step);
                    if (book) { this.notebook = book; this.noteStatus = '就绪'; }
                    if (prior) recovered = {state:'success',detail:'笔记已保存',value:{id:prior.noteId}};
                    else if (!book && batch.phase === 'note') {
                        recovered = {state:'note_interrupted',detail:'笔记保存结果待核对，已结束等待'};
                        // A short clock releases the remaining game actions while the original note is being verified.
                        corrections.push(verifyNote(step,origin,reading));
                    }
                }
            }
            const execute = async (call:ToolCall, progress:PendingBatch, action:Action): Promise<StepResult> => {
                if (isNote(call.tool)) return this.writeNote(call,progress,game,stream,active,corrections);
                if (call.tool === 'recall') return this.recall(call,progress,active);
                if (call.tool === 'wait') return {state:'success',detail:'等待新事件'};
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
                return {window:live?.room.window_id ?? null,closed:!currentTurn() || this.speechEnded,replayPending:s.historyPending,
                    permissions:{live:live?.self.current_game ? this.menu(live,batchId).filter(a => batch.automatic || withinQuota(a,batchId)) : [],notesReady:this.noteStatus === '就绪',
                        signup:signup ? {standing:live.self.current_game!.submitted.find(r => r.action === 'sheriff_candidacy')?.standing ?? declaredStanding} : undefined,
                        passCompleted:this.submittedSkills.size > 0 && !this.consumed.has('pass')}};
            };
            const steps = await executeBatch(batch,context,execute,progress => this.checkpoint(progress),waitForReplay,recovered);
            if (controller.signal.aborted) return;
            this.pendingBatch = undefined;
            this.pendingBatchWindow = undefined;
            const liveWindow = s.pair?.room.window_id ?? window;
            const same = origin === liveWindow;
            const failure = steps.find(stopsBatch);
            const outcome = failure?.detail ?? steps.at(-1)?.detail ?? '待机';
            if (batch.automatic) {
                const {reason,label} = batch.automatic;
                if (same && failure?.state === 'failed' && menu[0]) this.autoRetryAt.set(JSON.stringify(menu[0]),performance.now()+1000);
                this.recordAutomatic(pair,reason,label+'，'+outcome,steps,corrections,label,origin,liveWindow,batch.evidence?.version);
                this.saveBudget();
                return;
            }
            this.setBatchFeedback(memory,{window:origin,steps},liveWindow);
            if (same && currentTurn()) {
                batch.priorFailures = this.failures;
                this.accountBatch(s.pair!,steps);
            } else this.saveBudget();
            if (steps.some(step => step.tool === 'wait' && step.state === 'success') && !failure && same && active()) {
                this.seenPrivateSeq = evidence?.privateSeq ?? '0';
                this.waitBasis = evidence?.waitBasis ?? '';
                this.saveBudget(this.followUpReserved || !passive || !evidence);
            }
            if (same && steps.length && steps.every(step => isNote(step.tool)) && !failure) this.saveBudget(true);
            this.status = outcome;
            const entry = decision?.entry ?? {kind:'restored',seat:pair.self.current_game!.seat,version:evidence?.version,window:origin};
            void this.recordDecision(archive,memory,pair,{...entry,outcome,steps,priorFailures:batch.priorFailures,
                failures:afterRound(batch.priorFailures,roundOutcome(steps))},corrections);
        };
        void run().catch(() => {
            if (!controller.signal.aborted) {
                this.pendingBatch = undefined;
                this.status = '无法处理本席决策';
                this.setFeedback(memory,{window,detail:this.status});
                if (currentTurn()) { this.failureRounds.set(localId(),'failed'); this.saveBudget(); }
            }
        }).finally(() => {
            if (this.controller === controller) {
                this.executing = false; this.controller = undefined; this.pendingActions = undefined;
                if (this.status === '排队' || this.status === '思考')
                    this.status = (this.feedback?.window === window ? this.feedback.detail : undefined) ?? '待机';
                if (s.online) this.update(s.pair);
            }
        });
    }
}

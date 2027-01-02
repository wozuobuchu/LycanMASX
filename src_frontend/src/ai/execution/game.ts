import { actionKey, isSpeechSkill, type StepRef } from '../../protocol/actions.ts';
import type { Action, Fields, Pair } from '../../protocol/messages.ts';
import type { GameSession } from '../../session/game-session.svelte';
import { moveArgs, toolName, turnScope } from '../action-adapter.ts';
import { actionMenu, hasApplied, isPrivateChat, signupComplete } from '../action-menu.ts';
import { actionResult } from '../action-result.ts';
import { expiredSelection, passScope, type BatchStep, type ConfirmedAction, type PendingBatch, type StepResult } from '../batch.ts';
import { MAX_WINDOW_REQUESTS } from '../budget.ts';
import type { StepCorrection } from '../decision-feedback.ts';
import { ownsSavedWrite, saveCheckpoint } from '../decision-recovery.ts';
import type { ToolCall } from '../providers.ts';
import type { GameMemory } from '../game-memory.ts';
import type { WindowState } from '../seat-state.ts';
import { speechOrder } from '../speech-direction.ts';

function onlyHandoffRemains(batch:PendingBatch) {
    return batch.remaining.slice(1).every(call => call.tool === 'end_speak');
}

export function reconcileWrite(session:Pick<GameSession,'queue'>, state:Pick<WindowState,'pendingBatch'|'attempts'>, pair:Pair) {
    const batch = state.pendingBatch;
    const canHandOff = state.attempts >= MAX_WINDOW_REQUESTS && batch &&
        batch.remaining[0]?.tool === 'speak' && (session.queue?.pendingState === 'unknown' || onlyHandoffRemains(batch));
    session.queue?.reconcileObserved(pair,!!canHandOff);
}

type GameContext = {
    session:Pick<GameSession,'pair'|'queue'|'online'|'deadline'|'history'|'historyPending'>;
    state:WindowState;
    memory:GameMemory;
    pair:Pair;
    ownsGame:(live:Pair) => boolean;
    rehosted:boolean;
    signal:AbortSignal;
    deadline:() => number;
    waitingForConnection:() => boolean;
    waitForChange:(until?:number) => Promise<void>;
    checkpoint:(progress:PendingBatch) => void;
};

/** Track the original offer and apply both live and restored receipts to this batch's permissions. */
export class GameCommands {
    private readonly context:GameContext;
    private readonly turn:string;
    private readonly order?:Action;
    private declaredStanding?:boolean;
    readonly corrections:StepCorrection[] = [];

    constructor(context:GameContext, batch:PendingBatch, recovered?:StepResult) {
        this.context = context;
        const {pair,state} = context;
        this.turn = turnScope(pair);
        if (batch.window !== state.id) return;
        const order = this.order = speechOrder(pair,batch.offered);
        if (!order) return;
        const key = state.speechOrderKey = actionKey(order);
        // A lost queue record cannot prove that a captured order was never sent.
        if (recovered?.state === 'unconfirmed' && batch.remaining[0]?.tool === toolName(order) && !state.consumed.has(key))
            state.consumed.set(key,undefined);
    }

    permissions(live:Pair | null) {
        const {session,state,memory} = this.context;
        const signup = live?.room.current_game?.phase === 'sheriff_signup' && signupComplete(live,session,state);
        return {
            rehosted:this.context.rehosted,
            live:live?.self.current_game ? actionMenu(live,session,memory,state,'execute') : [],
            signup:signup ? {standing:live.self.current_game!.submitted.find(r => r.action === 'sheriff_candidacy')?.standing ?? this.declaredStanding} : undefined,
            passCompleted:state.submittedSkills.size > 0 && !state.consumed.has('pass'),
        };
    }

    private remember(action:Action, args:Fields, sequence?:string) {
        if (this.context.signal.aborted || isPrivateChat(action)) return;
        const {pair,state,memory} = this.context;
        const board = pair.room.current_game!;
        const key = actionKey(action);
        if (action.action === 'pass') state.passSequence = sequence;
        if (action.action === 'sheriff_candidacy' && board.phase === 'sheriff_signup') {
            this.declaredStanding = args.standing === true;
            state.signupConfirmed = true;
            saveCheckpoint(memory,state);
        } else if (action.action === 'use_skill') {
            // Completed tool calls omit empty targets. Compare them to live offers in wire form.
            state.submittedSkills.set(key,{targets:[],...args});
        } else if (action.action !== 'game_chat') {
            state.consumed.set(key,undefined);
            if (action.action === 'end_speech' || (action.action === 'sheriff_candidacy' && board.speaker === pair.self.current_game!.seat))
                state.speechEnded = true;
        }
    }

    replay(step:BatchStep, offered:Action[]) {
        // The batch can outlive the queue's watermark and the board can lag behind a receipt.
        if (step.sequence !== undefined) this.context.session.queue?.observeSequence(this.context.pair,step.sequence);
        if (this.order && step.tool === toolName(this.order) && step.state === 'unconfirmed')
            this.context.state.consumed.set(actionKey(this.order),undefined);
        if (step.state !== 'success') return;
        const action = offered.find(a => toolName(a) === step.tool);
        if (action) this.remember(action,step.args,step.sequence);
    }

    resume({action,args,sequence}:ConfirmedAction) {
        const {session,pair} = this.context;
        session.queue?.observeSequence(pair,sequence);
        this.remember(action,args,sequence);
        return this.waitForInterruptBoard(action,sequence);
    }

    async execute(call:ToolCall, progress:PendingBatch, action:Action):Promise<StepResult> {
        const {session,state,memory} = this.context;
        const live = session.pair!;
        // Even an unsent batch restored from an older client must use this seat's preset.
        if (live.room.current_game?.phase === 'speech_order') {
            if (!speechOrder(live,[action])) return {state:'expired',detail:memory.text('actionWindowClosed')};
            call.args = {choice:memory.speech.direction,targets:[]};
        }
        const args = moveArgs(live,action,call.args);
        if (!args) {
            // The input passed the original offer. A reconnect can change the targets of a surviving tool.
            if (this.context.rehosted || progress.transportIssue) {
                state.replacement = true;
                return expiredSelection(progress.transportIssue,memory.text);
            }
            const {parseToolInput,toolInput} = await import('../tool-input.ts');
            const {error} = parseToolInput(toolInput(action,[],undefined,memory.text),call.args,false,memory.text);
            return {state:'failed',detail:error ?? memory.text('permissionsChangedChooseFromThe')};
        }
        const outcome = await this.submit(action,args,progress,{batchId:call.batchId!,index:call.index});
        if (outcome.state === 'success') this.remember(action,args,outcome.sequence);
        return outcome;
    }

    private async submit(action:Action, args:Fields, batch:PendingBatch, step:StepRef):Promise<StepResult> {
        const {session:s,state,memory,signal,checkpoint,waitForChange,ownsGame} = this.context;
        const key = actionKey(action);
        const independentHandoff = action.action === 'game_chat' && action.channel === 'game' && onlyHandoffRemains(batch);
        const scope = action.action === 'pass' ? passScope(batch,state.submittedSkills) : undefined;
        const submission = s.queue?.submitTracked(action,args,step,independentHandoff || undefined,scope);
        if (!submission) return {state:'failed',detail:memory.text('queueRejectedAction')};
        batch.phase = 'wire';
        checkpoint(batch);
        const accepted = await submission.finished;
        // The old connection's clock cannot settle a pending write. Reconcile it on the restored feed.
        while (!accepted && !signal.aborted) {
            if (s.online && s.pair) {
                if (!ownsGame(s.pair)) break;
                if (!s.historyPending) reconcileWrite(s,state,s.pair);
                // A new queue is empty before restore. During replay only the original
                // command's own terminal receipt can release the runner.
                if (!s.queue?.hasPending && (!s.historyPending || s.queue?.receiptFor(step)?.id === submission.receipt().id)) break;
            }
            await waitForChange();
        }
        const original = submission.receipt();
        const recovered = !accepted && s.pair && ownsGame(s.pair) ? s.queue?.receiptFor(step) : undefined;
        const receipt = recovered && recovered.id === original.id &&
            (original.sequence === undefined || recovered.sequence === original.sequence) &&
            ownsSavedWrite(batch,recovered) ? recovered : original;
        const result = actionResult(receipt,args,memory.text);
        if (result.state === 'unconfirmed' || result.state === 'expired') result.transportIssue ??= batch.transportIssue;
        if (receipt.lateReceipt) this.corrections.push({step,receipt:receipt.lateReceipt});
        if (receipt.state !== 'accepted') {
            if (!receipt.state || receipt.state === 'unknown' || receipt.state === 'checking') state.consumed.set(key,step);
            return result;
        }
        const sequence = receipt.sequence;
        batch.confirmed = {action,args,sequence,commandId:receipt.id,protocolCheck:receipt.protocolCheck};
        checkpoint(batch);
        await this.waitForInterruptBoard(action,sequence);
        return result;
    }

    private async waitForInterruptBoard(action:Action, sequence?:string) {
        // Even an accepted interrupt may have been neutralized. Only its paired board can authorize the next step.
        if (!isSpeechSkill(action,this.context.pair.room.current_game?.phase) || sequence === undefined) return;
        const {session:s,signal,waitingForConnection,waitForChange,deadline} = this.context;
        while (!signal.aborted && (waitingForConnection() ||
            s.online && s.pair?.room.running && turnScope(s.pair) === this.turn && this.context.ownsGame(s.pair) &&
            !hasApplied(s.pair,sequence) && s.deadline !== null && performance.now() < s.deadline))
            await waitForChange(deadline());
    }
}

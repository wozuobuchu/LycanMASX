import { Language, translator, type Translate } from '../i18n/index.ts';
import type { StepRef } from '../protocol/actions.ts';
import type { Fields } from '../protocol/messages.ts';
import { canUseBatch, chargeBatch, type BatchIds } from '../storage/batches.ts';
import { requestPurpose, type RequestBudget } from './budget.ts';
import type { PendingBatch } from './batch.ts';
import { FailureHistory, type Feedback } from './decision-feedback.ts';
import type { Discussion } from './discussion.ts';
import type { Listening } from './listening.ts';
import { SeatNotebook } from './notebook.ts';
import { toolPolicy } from './tool-policy.ts';
import type { Waters } from '../protocol/history.ts';
import type { recallPage } from './context/recall.ts';

export type RunnerPhase = 'queued'|'thinking'|'syncing'|'executing';
export type SeatActivity = {phase:RunnerPhase|'idle'|'joined'|'wrong_room'|'waiting'|'loading_notes'} | SeatResult;
type SeatResult = {phase:'result'; detail:string; step?:StepRef};

export type Recall = ReturnType<typeof recallPage> & {query:string; gap:boolean};

/** Shared only across windows of one player, game and private stream. */
export class GameMemory {
    readonly key:string;
    readonly notebook:SeatNotebook;
    readonly text:Translate;
    readonly language:Language;
    reviewed:Waters = {};
    feedback?:Feedback;
    listening?:Listening;
    discussion?:Discussion;
    constructor(key:string, language:Language = Language.Simplified) {
        this.key = key;
        this.language = language;
        this.text = translator(language);
        this.notebook = new SeatNotebook(this.text);
    }
}

/** Switching windows discards all of these permissions, reservations and retries together. */
export class WindowState {
    readonly id:string;
    readonly history = new FailureHistory();
    readonly consumed = new Map<string,StepRef | undefined>();
    readonly submittedSkills = new Map<string,Fields>();
    readonly autoRetryAt = new Map<string,number>();
    attempts = 0;
    speechEnded = false;
    expired = false;
    finishAfterNotes = false;
    recalled?:Recall;
    toolBatches:Record<string,BatchIds> = {};
    followUpReserved = false;
    replacement = false;
    waitingFor?:string[];
    signupConfirmed = false;
    passSequence?:string;
    skipStatus?:SeatResult;
    pendingBatch?:PendingBatch;
    constructor(id:string) { this.id = id; }
    get failures() { return this.history.count; }

    budget(listening:boolean):RequestBudget {
        const failures = this.failures;
        return {count:this.attempts,failures,listening,
            purpose:requestPurpose(this.attempts,failures,this.followUpReserved,this.replacement)};
    }

    allows(tool:string, batchId?:string) {
        const group = toolPolicy(tool).batchGroup;
        return group === null || canUseBatch(this.toolBatches[group],batchId);
    }

    charge(tool:string, batchId:string) {
        const group = toolPolicy(tool).batchGroup;
        if (group !== null) chargeBatch(this.toolBatches[group] ??= [],batchId);
    }
}

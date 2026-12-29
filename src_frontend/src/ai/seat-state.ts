import type { StepRef } from '../protocol/actions.ts';
import type { Fields } from '../protocol/messages.ts';
import { requestPurpose, type RequestBudget } from './budget.ts';
import type { PendingBatch } from './batch.ts';
import { FailureHistory } from './decision-feedback.ts';
import type { recallPage, RecallSearch } from './context/recall.ts';
import type { RecallLog } from './context/recall-log.ts';

export type RunnerPhase = 'queued'|'thinking'|'syncing'|'executing';
export type SeatActivity = {phase:RunnerPhase|'idle'|'joined'|'wrong_room'|'waiting'|'loading_notes'} | SeatResult;
type SeatResult = {phase:'result'; detail:string; step?:StepRef};

export type Recall = ReturnType<typeof recallPage> & RecallSearch & {gap:boolean; page?:number; omittedCount?:number};
export type RequestTiming = {count:number; totalMs:number; lastMs:number};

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
    recalled?:Recall;
    recallLog:RecallLog = {calls:[]};
    timing?:RequestTiming;
    followUpReserved = false;
    replacement = false;
    waitingFor?:string[];
    signupConfirmed = false;
    speechOrderKey?:string;
    passSequence?:string;
    skipStatus?:SeatResult;
    pendingBatch?:PendingBatch;
    constructor(id:string) { this.id = id; }
    get failures() { return this.history.count; }

    budget():RequestBudget {
        const failures = this.failures;
        return {count:this.attempts,failures,
            purpose:requestPurpose(this.attempts,failures,this.followUpReserved,this.replacement)};
    }
}

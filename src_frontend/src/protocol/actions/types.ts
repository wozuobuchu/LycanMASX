import type { Action, Fields } from '../messages.ts';
import type { PassScope } from './rules.ts';

export type State = 'queued' | 'sending' | 'checking' | 'accepted' | 'signup_closed' | 'speech_ended' | 'skill_reopened' | 'vote_reopened' | 'action_invalidated' | 'failed' | 'unknown';
export function isInvalidated(state: State | undefined) {
    return state === 'skill_reopened' || state === 'vote_reopened' || state === 'action_invalidated';
}
export type CommandReceipt = {state:'accepted'} | {state:'failed'; code:string};
export type LateUpdate = CommandReceipt | 'duplicate_action';
export type LateReceipt = Promise<CommandReceipt | undefined>;
export type StepRef = {batchId:string; index:number};
export type ProtocolCheck = {window?:string; version:string; lastSequence:string|null};
export function sameStep(a: StepRef | undefined, b: StepRef | undefined) {
    return !!a && !!b && a.batchId === b.batchId && a.index === b.index;
}
export type Update = (key: string, state: State, code?: string, sequence?: string, lateReceipt?: LateReceipt) => void;
export type Intent = {id:string; key:string; action:Action; args:Fields; room:string; game:string|null; window:string|undefined; running:boolean;
    stream:string; sequence?:string; before:string|null; sentVersion?:string; water?:string; echoCount?:number; knowledgeBefore?:number; attempts:number; result?:State;
    step?:StepRef; independentHandoff?:boolean; passScope?:PassScope; code?:string; closed?:boolean; verified?:CommandReceipt; protocolCheck?:ProtocolCheck;
    transportIssue?:string; noReplay?:boolean; duplicate?:true; awaitingSequence?:true};
export type ReceiptState = Exclude<State,'queued'|'sending'|'checking'>;

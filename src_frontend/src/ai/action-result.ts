import { defaultText } from '../i18n/index.ts';
import type { State } from '../protocol/actions.ts';
import { isId, type Fields } from '../protocol/messages.ts';
import type { StepResult } from './batch.ts';

export function holdsPendingBatch(step: StepResult) {
    if (step.state !== 'unconfirmed' || !step.commandId) return false;
    // A reopened choice with an unused sequence costs no batch unless a late receipt proves acceptance.
    const last = step.protocolCheck?.lastSequence;
    return !(step.invalidated && isId(step.sequence) && (last === null || isId(last) && BigInt(last) < BigInt(step.sequence)));
}

export function rejectedStep(code: string, args:Fields, t = defaultText): StepResult {
    if (code === 'stale_window' || code === 'deadline_passed') return {state:'expired',expiry:code,detail:code};
    if (code !== 'invalid_target') return {state:'failed',detail:code};
    const submitted = Object.entries(args).filter(([field]) => ['target','targets','helpers'].includes(field))
        .map(([field,value]) => field+'='+JSON.stringify(value)).join(t('listSeparator'));
    return {state:'failed',detail:t('invalidTarget', {targets:submitted})};
}

function interruptedStep(state: State | undefined, code: string | undefined, args:Fields, t = defaultText): StepResult {
    switch (state) {
        case 'failed': return rejectedStep(code ?? 'invalid_command',args,t);
        case 'signup_closed': return {state:'skipped',detail:t('previousCandidacyRetained')};
        case 'speech_ended': return {state:'speech_ended',detail:t('speechClosedHandoffUnconfirmed')};
        case 'skill_reopened': return {state:'unconfirmed',invalidated:true,detail:t('skillResultUnconfirmed'),nextAction:t('choiceExpiredSelectACurrent')};
        case 'vote_reopened': return {state:'unconfirmed',invalidated:true,detail:t('voteUnconfirmed'),nextAction:t('seatIsNoLongerEligible', {seat:args.target})};
        case 'action_invalidated': return {state:'unconfirmed',invalidated:true,detail:t('previousActionUnconfirmed'),nextAction:t('actionExpiredContinueWithAvailable')};
        default: return {state:'unconfirmed',detail:code && code !== 'verification_closed' ? code : t('couldNotConfirmResult')};
    }
}

type CommandResult = {
    id?:string;
    state?:State;
    code?:string;
    sequence?:string;
    protocolCheck?:StepResult['protocolCheck'];
};

/** A live submission and a recovered wire step carry the same evidence. */
export function actionResult(receipt:CommandResult | undefined, args:Fields, t = defaultText):StepResult {
    const result = receipt?.state === 'accepted' ? {state:'success' as const,detail:t('accepted')}
        : interruptedStep(receipt?.state,receipt?.code,args,t);
    return {...result,commandId:receipt?.id,sequence:receipt?.sequence,protocolCheck:receipt?.protocolCheck};
}

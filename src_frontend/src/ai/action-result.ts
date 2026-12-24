import type { State } from '../protocol/actions.ts';
import { isId, type Fields } from '../protocol/messages.ts';
import type { StepResult } from './batch.ts';

export function holdsPendingBatch(step: StepResult) {
    if (step.state !== 'unconfirmed' || !step.commandId) return false;
    // A reopened choice with an unused sequence costs no batch unless a late receipt proves acceptance.
    const last = step.protocolCheck?.lastSequence;
    return !(step.invalidated && isId(step.sequence) && (last === null || isId(last) && BigInt(last) < BigInt(step.sequence)));
}

export function rejectedStep(code: string, args: Fields): StepResult {
    if (code === 'stale_window' || code === 'deadline_passed') return {state:'expired',expiry:code,detail:code};
    if (code !== 'invalid_target') return {state:'failed',detail:code};
    const submitted = Object.entries(args).filter(([field]) => ['target','targets','helpers'].includes(field))
        .map(([field,value]) => field+'='+JSON.stringify(value)).join('、');
    return {state:'failed',detail:'invalid_target：服务端拒绝本次目标（'+submitted+'），请按最新候选座号、人数和技能规则重新选择'};
}

export function interruptedStep(state: State | undefined, code: string | undefined, args: Fields): StepResult {
    switch (state) {
        case 'failed': return rejectedStep(code ?? 'invalid_command',args);
        case 'signup_closed': return {state:'skipped',detail:'已保留原报名选择'};
        case 'speech_ended': return {state:'speech_ended',detail:'发言窗口已结束，交棒结果未确认'};
        case 'skill_reopened': return {state:'unconfirmed',invalidated:true,detail:'原技能提交结果未确认',nextAction:'原选择已失效，请按当前可用行动重选'};
        case 'vote_reopened': return {state:'unconfirmed',invalidated:true,detail:'原投票结果未确认',nextAction:'目标 '+args.target+' 号已失效，请按最新候选重新投票'};
        case 'action_invalidated': return {state:'unconfirmed',invalidated:true,detail:'原行动结果未确认',nextAction:'原行动已失效，请按当前可用工具继续行动'};
        default: return {state:'unconfirmed',detail:code && code !== 'verification_closed' ? code : '未能确认本项结果'};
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
export function actionResult(receipt:CommandResult | undefined, args:Fields):StepResult {
    const result = receipt?.state === 'accepted' ? {state:'success' as const,detail:'已受理'}
        : interruptedStep(receipt?.state,receipt?.code,args);
    return {...result,commandId:receipt?.id,sequence:receipt?.sequence,protocolCheck:receipt?.protocolCheck};
}

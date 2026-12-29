import type { PromptTranslate } from '../../i18n/prompts.ts';
import { MAX_WINDOW_REQUESTS } from '../budget.ts';
import { object, type Fields } from '../../protocol/messages.ts';
import type { RecallLog } from '../context/recall-log.ts';
import type { RequestTiming } from '../seat-state.ts';
import { isNote, toolPolicy } from '../tool-policy.ts';
import type { OfferedAction } from './options.ts';
import type { SpeechPrompt } from './speech.ts';

// remainingMs already excludes the submission reserve.
const SHORT_DECISION_MS = 65_000;

type Progress = {
    timing?:RequestTiming; log?:RecallLog; newEvents?:number;
    remainingMs:number; requestsRemaining?:number; gap:boolean;
    night:boolean; packAttack:boolean;
    blocked:boolean; options:OfferedAction[]; speech:SpeechPrompt;
    firstRequest?:boolean; feedback:unknown; window:string;
};

// Only the latest model batch can establish a missed action. A failed request can inherit steps.
function noteReceipt(feedback:unknown, window:string) {
    if (!object(feedback) || feedback.window !== window || feedback.automatic || feedback.requestFailed ||
        feedback.superseded || feedback.modelBeforeAutomatic || !Array.isArray(feedback.steps)) return;
    let result:'noteEditsDone'|'noteEditsPending'|'noteEditsFailed'|undefined;
    for (const step of feedback.steps) {
        if (!object(step) || typeof step.tool !== 'string' || step.lateReceipt || step.nextAction) return;
        if (step.tool === 'set_speech_direction') continue;
        if (!isNote(step.tool)) return;
        if (step.state === 'success') result ??= 'noteEditsDone';
        else if (step.state === 'note_pending') {
            if (result !== 'noteEditsFailed') result = 'noteEditsPending';
        } else if (step.state === 'failed' || step.state === 'expired' || step.state === 'skipped') result = 'noteEditsFailed';
        else return;
    }
    return result;
}

// Public speech takes precedence over optional withdrawal and skills in the same menu.
function suggestedSeconds(options:OfferedAction[], speech:SpeechPrompt) {
    if (options.some(a => a.tool === 'speak')) return speech.closing ? 40 : 30;
    if (options.some(a => a.action === 'vote')) return 10;
    if (options.some(a => a.action === 'use_skill' || a.action === 'decision')) return 15;
    if (options.some(a => a.action === 'sheriff_candidacy')) return 5;
}

/** Old receipts suppress time pressure without putting the new window's task on hold. */
export function pendingCommands(feedback:unknown, window:string) {
    let any = false;
    const steps:Fields[] = [], issues:Fields[] = [];
    function visit(batch:unknown) {
        if (!object(batch)) return;
        for (const [rows,current] of [[batch.steps,steps],[batch.transportIssues,issues]] as const) {
            if (!Array.isArray(rows)) continue;
            for (const row of rows) {
                if (!object(row) || row.state !== 'unconfirmed' && row.state !== 'speech_ended') continue;
                any = true;
                if ((row.window ?? batch.window ?? window) === window) current.push(row);
            }
        }
        // A retry or an automatic move may have displaced a still-unsettled receipt.
        visit(batch.modelBeforeAutomatic);
        visit(batch.previousBatch);
    }
    visit(feedback);
    // A reopened skill retains an unconfirmed result. Its transport summary omits invalidated.
    const blocking = steps.some(step => step.invalidated !== true) || issues.some(issue =>
        !steps.some(step => typeof step.batchId === 'string' && step.batchId === issue.batchId &&
            typeof step.index === 'number' && step.index === issue.index));
    return {any,current:steps.length > 0 || issues.length > 0,blocking};
}

/** Describe the cost of another lookup without changing the menu or dispatch budget. */
export function decisionProgress(t:PromptTranslate, input:Progress) {
    const {timing,log,newEvents,remainingMs,requestsRemaining,gap,blocked,options,speech,feedback,window} = input;
    const calls = log?.calls ?? [];
    const recallRounds = new Set(calls.map(row => row.batchId)).size;
    const previousRequestMs = timing && Math.round(timing.lastMs);
    const averageRequestMs = timing && Math.round(timing.totalMs / timing.count);
    const clock = {previousRequestMs,averageRequestMs,newEventsSinceLastRequest:newEvents,
        recallRounds,recallCalls:calls.length};
    const hasAction = options.some(a => toolPolicy(a.tool).executor === 'game' &&
        (a.action !== 'game_chat' || a.channel === 'game'));
    const hints:string[] = [];
    if (input.packAttack && options.some(a => a.action === 'pass')) hints.push(t('tacticalPass'));
    if (blocked || !hasAction) return {clock,hint:hints.join(' ')};

    const last = calls.at(-1);
    const batch = calls.filter(call => call.batchId === last?.batchId);
    if (log?.incomplete) hints.push(t('recallUncertain'));
    else if (last && batch.every(call => call.state === 'success')) {
        if (gap || batch.some(call => call.gap || call.unknownPeriod))
            hints.push(t('recallUncertain'));
        else if (newEvents) hints.push(t('recallUpdated'));
        else if (batch.every(call => call.repeated)) hints.push(t('recallRepeated'));
        else if (batch.every(call => call.count === 0)) hints.push(t('recallEmpty'));
        else hints.push(t('recallReady',{rounds:recallRounds,calls:calls.length}));
    }
    // One request to search and another to act. The estimate is advisory, including network time.
    const wait = Math.max(previousRequestMs ?? 0,averageRequestMs ?? 0);
    const short = remainingMs <= SHORT_DECISION_MS;
    const searched = !!last || !!log?.incomplete;
    // A late batch can be wrapped in the new window before its first request.
    const currentReply = object(feedback) && feedback.window === window &&
        (feedback.automatic || feedback.requestFailed || Array.isArray(feedback.steps));
    const first = !timing && !searched && !currentReply &&
        (input.firstRequest ?? (requestsRemaining === undefined || requestsRemaining === MAX_WINDOW_REQUESTS-1));
    const seconds = suggestedSeconds(options,speech);
    const urgent = requestsRemaining === 0 || remainingMs <= Math.max(10_000,2*wait) ||
        (seconds !== undefined && remainingMs < seconds*1000);
    const notes = noteReceipt(feedback,window);
    const canSearch = !input.packAttack && !urgent && options.some(a => a.action === 'recall');
    if (previousRequestMs !== undefined) {
        hints.push(t('decisionCost',{previous:Math.round(previousRequestMs/100)/10,remaining:Math.round(remainingMs/100)/10}));
        if (remainingMs <= previousRequestMs) hints.push(t('decisionHurry'));
    } else if (short) hints.push(t('shortDecision',{seconds:Math.max(1,Math.ceil(remainingMs/1000))}));

    if (first && seconds && !urgent) hints.push(t('decisionTarget',{seconds}));
    if (options.some(a => a.action === 'vote')) hints.push(t('votePromptly'));
    else if (!input.packAttack && input.night && options.some(a => a.action === 'use_skill')) {
        hints.push(t(searched ? 'finishNightAction' : 'chooseNightSkills'));
        if (options.some(a => a.action === 'pass')) hints.push(t('passNightSkills'));
        if (canSearch && first) hints.push(t('recallEarly'));
        else if (canSearch && searched && !notes) hints.push(t('recallMissingFact'));
    } else if (canSearch && speech.followUp && searched) hints.push(speech.followUp);
    else if (canSearch && !notes && (short || !searched)) hints.push(t('recallIfNeeded'));
    if (options.some(a => a.action === 'use_skill' || a.action === 'decision')) hints.push(t('submitSkill'));
    if (notes) hints.push(t(notes),t('actAfterNotes'));
    if (urgent) hints.push(t('actNow'));
    return {clock,hint:hints.join(' ')};
}

import type { PromptTranslate } from '../../i18n/prompts.ts';
import type { RoleId } from '../../data/catalog.ts';
import { object, type Action, type Board, type Fields } from '../../protocol/messages.ts';
import { follows } from '../../protocol/history.ts';
import { toolName } from '../action-adapter.ts';
import { toolPolicy } from '../tool-policy.ts';

type Turn = {id:string; seat:number};

// Walk only the contiguous public suffix. A vote, a previous PK round or another
// day ends the search. A duel or a prevented explosion can interrupt the same round.
function precedingTurns(board:Board, events:Fields[], firstWindow:string, phase:string) {
    const turns:Turn[] = [];
    const start = events.findIndex(e => e.event === 'window_opened' && e.window_id === firstWindow &&
        e.phase === board.phase && e.day === board.day && e.night === board.night);
    for (let i = start - 1; i >= 0; i--) {
        const event = events[i];
        if (!follows(String(events[i+1].seq),String(event.seq))) break;
        if (event.event === 'vote_result' && event.result === 'pk') return {turns:turns.reverse(), knownStart:true};
        if (event.event !== 'window_opened') continue;
        if (event.phase === phase && event.day === board.day && event.night === board.night && typeof event.speaker === 'number') {
            turns.push({id:String(event.window_id),seat:event.speaker});
        } else if (event.day !== board.day || event.night !== board.night ||
            !['last_words','death_skill','badge_transfer','alchemy','duel_pursuit','induced_explosion'].includes(String(event.phase))) {
            return {turns:turns.reverse(), knownStart:true};
        }
    }
    return {turns:turns.reverse(), knownStart:false};
}

function summarize(board:Board, phase:string, events:Fields[], turns:Turn[], prefixUnknown:boolean, historyGap:boolean, t:PromptTranslate) {
    const windows = turns.map(({id,seat}) => ({
        id, seat, spoke:false, complete:false,
    }));
    const byId = new Map(windows.map(window => [window.id,window]));
    let open: typeof windows[number] | undefined;
    let lastSeq:string | undefined;
    for (const event of events) {
        const seq = String(event.seq);
        if (lastSeq === undefined || !follows(seq,lastSeq)) open = undefined;
        lastSeq = seq;
        if (event.event === 'window_opened') {
            const window = byId.get(String(event.window_id));
            const matches = window && event.speaker === window.seat && event.phase === phase &&
                event.day === board.day && event.night === board.night;
            if (open) open.complete = true;
            open = matches ? window : undefined;
        } else if (event.event === 'chat' && event.channel === 'game') {
            const window = byId.get(String(event.window_id));
            if (window && window.seat === event.seat) window.spoke = true;
        }
    }
    // With a truncated prefix the first visible speaker may have spoken before an interruption.
    if (prefixUnknown && windows.length) windows[0].complete = false;
    const prior = [...new Set(turns.map(w => w.seat))].map(seat => {
        const parts = windows.filter(w => w.seat === seat);
        return {seat, spoke:parts.some(w => w.spoke), complete:parts.every(w => w.complete)};
    });
    const skipped = prior.filter(w => w.complete && !w.spoke).map(w => w.seat);
    const seats = (group: number[]) => group.map(seat => t('seatNumber', {seat})).join(t('listSeparator'));
    const gapNote = historyGap || prefixUnknown || prior.some(w => !w.complete) ? t('incompleteRecords') : '';
    const past = skipped.length ? t('skipped', {seats:seats(skipped), gap:gapNote}) :
        historyGap || prefixUnknown || prior.some(w => !w.complete && !w.spoke) ? t('skipRecordsIncomplete') : t('noSkips', {gap:gapNote});
    return {past,seats,spoken:prior.filter(w => w.spoke).map(w => w.seat)};
}

/** Summarize the speaking round immediately preceding this ballot, even after speech state has cleared. */
export function ballotProgress(board:Board, events:Fields[], historyGap:boolean, t:PromptTranslate) {
    const phase = board.phase === 'tie_vote' ? 'tie_speech' : board.phase === 'sheriff_vote' ? 'sheriff_speech' : 'day_speech';
    const {turns,knownStart} = precedingTurns(board,events,board.window_id,phase);
    if (!turns.length) return t('skipRecordsIncomplete');
    const interrupted = !knownStart && canResumeSpeech(board,phase);
    const {past,seats,spoken} = summarize(board,phase,events,turns,interrupted,historyGap || !knownStart,t);
    return (spoken.length ? t('alreadySpoke',{seats:seats(spoken)}) : '') + past;
}

function canResumeSpeech(board:Board, phase:string) {
    const {deck}=board.configuration;
    // A night shield also covers campaign and sheriff runoff speeches.
    if (deck.awakened_guard > 0) return true;
    const exile = phase === 'day_speech' || (phase === 'tie_speech' && board.vote?.kind === 'exile');
    return exile && (deck.knight > 0 || deck.awakened_knight > 0 || deck.awakened_white_wolf_king > 0);
}

function speechOrder(board:Board, speech:NonNullable<Board['speech']>, events:Fields[], historyGap:boolean, t:PromptTranslate) {
    const firstWindow = BigInt(board.window_id) - BigInt(speech.index);
    const before = precedingTurns(board,events,String(firstWindow),board.phase);
    const prefixUnknown = !before.knownStart && canResumeSpeech(board,board.phase);
    const order = [...new Set([...before.turns.map(w => w.seat), ...speech.order])];
    const index = order.indexOf(speech.current);
    const current = speech.order.slice(0,speech.index).map((seat,i) => ({
        id:String(firstWindow + BigInt(i)), seat,
    }));
    const turns = [...before.turns,...current].filter(w => w.seat !== speech.current);
    const {past,seats} = summarize(board,board.phase,events,turns,prefixUnknown,historyGap,t);
    const remaining = order.slice(index+1);
    const scope = prefixUnknown ? t('visibleSpeakingOrder') : t('speakingOrder');
    const sequence = order.map(seat => t('seatNumber', {seat})).join(' → ');
    let task = t('speechSequence', {scope, order:sequence, index:index + 1, count:order.length}) + past;
    task += remaining.length ? t('stillToSpeak', {seats:seats(remaining)}) : t('noFurtherSpeakers');
    return task;
}

// The command may be acknowledged before its public echo reaches the seat.
// A correction carries its own window, even when attached to a later batch.
function spokeInWindow(feedback:unknown, window:string):boolean {
    if (!object(feedback)) return false;
    const spoke = (step:unknown) => object(step) && step.tool === 'speak' && step.state === 'success';
    const confirmed = (rows:unknown) => Array.isArray(rows) && rows.some(s => object(s) && s.window === window && spoke(s));
    return feedback.window === window && Array.isArray(feedback.steps) && feedback.steps.some(spoke) ||
        confirmed(feedback.corrections) || confirmed(feedback.transportIssues) ||
        spokeInWindow(feedback.modelBeforeAutomatic,window) || spokeInWindow(feedback.previousBatch,window);
}

// Echoes and the last accepted write prove speech, but cannot describe a whole batch.
// A failed inference can inherit its predecessor's steps. Never present them as fresh receipts.
function confirmedOnlySpeech(feedback:unknown, window:string) {
    if (!object(feedback) || feedback.window !== window || !Array.isArray(feedback.steps) ||
        feedback.automatic || feedback.requestFailed || feedback.superseded || feedback.modelBeforeAutomatic) return false;
    for (const rows of [feedback.corrections,feedback.transportIssues])
        if (Array.isArray(rows) && rows.some(row => object(row) && row.window === window)) return false;
    let confirmed = false;
    for (const step of feedback.steps) {
        // A delivered correction leaves its marker on the step even after the notice is retired.
        if (!object(step) || typeof step.tool !== 'string' || step.nextAction || step.lateReceipt) return false;
        if (toolPolicy(step.tool).executor !== 'game') continue;
        if (step.tool !== 'speak' || step.state !== 'success') return false;
        confirmed = true;
    }
    return confirmed;
}

type SpeechInput = {
    board:Board; seat:number; actions:Action[]; events:Fields[]; gap:boolean;
    role:RoleId; passive:boolean; pending:boolean; acknowledged?:boolean; feedback:unknown;
};

export type SpeechPrompt = {
    defense:boolean; mayWithdraw:boolean; explosion:string; publicAdvice:string;
    task?:string; detail?:string; followUp?:string; referencePlay?:string; closing?:boolean;
};

/** Derive the task and tool guidance together from the current public speaking rights. */
export function speechPrompt({board,seat,role,actions,events,gap,passive,pending,acknowledged,feedback}:SpeechInput, t:PromptTranslate):SpeechPrompt {
    const {phase,vote,speaker,speech,window_id:window} = board;
    const defense = phase === 'tie_speech' && vote?.kind === 'exile';
    const campaign = phase === 'sheriff_speech' || phase === 'tie_speech' && vote?.kind === 'sheriff';
    const withdrawal = campaign && actions.find(a => a.action === 'sheriff_candidacy' && a.standing?.includes(false));
    const prompt:SpeechPrompt = {defense,mayWithdraw:!!withdrawal,explosion:defense ? t('speechSaveExplosion') : t('saveExplosion'),
        publicAdvice:defense ? t('speechPackPrivacy') : t('publicAdvice')};
    if (speaker == null) return prompt;
    if (speaker !== seat || passive) {
        if (speaker !== seat && actions.some(a => a.action === 'wait'))
            prompt.task = t('seatIsSpeakingWhileListening',{seat:speaker});
        return prompt;
    }
    const handoff = actions.some(a => a.action === 'end_speech');
    const speak = actions.some(a => a.action === 'game_chat' && a.channel === 'game');
    if (pending && (speak || handoff))
        return {...prompt,task:t('speechVerify'),detail:t('speechPublicChat')+t('speechVerify'),explosion:t('speechSaveExplosion')};
    const moves = actions.filter(a => a.action === 'use_skill' || a === withdrawal);
    const reminder = moves.length ? [
        confirmedOnlySpeech(feedback,window) ? t('speechReceipt') : '',
        t('speechExecute',{tools:moves.map(toolName).join(', ')}),
    ].filter(Boolean).join(' ') : '';
    if (!speak) return handoff ? {...prompt,task:[reminder,t('youMayYieldNowIf')].filter(Boolean).join(' ')} : prompt;

    const closing = phase === 'day_speech' && speech?.current === seat && speech.next === null && board.sheriff === seat;
    prompt.closing = closing;
    let goal = '';
    if (defense) goal = t('speechDefense');
    else if (campaign) goal = t('speechCampaign');
    else if (phase === 'last_words') goal = t('giveYourLastWords')+t('speechLastWords');
    else if (phase === 'day_speech') {
        goal = (closing ? t('asSheriffSpeakingLastRecommend') : t('speechDay')).trimEnd()+t('speechPlans');
        // The catalog's examples assume the player has already decided to reveal their information.
        if (role === 'seer') prompt.referencePlay = t('speechSeer');
        else if (role === 'mirror_maiden') prompt.referencePlay = t('speechMirrorMaiden');
    }

    const spoken = acknowledged || events.some(e => e.event === 'chat' && e.window_id === window && e.channel === 'game' && e.seat === seat) ||
        spokeInWindow(feedback,window);
    const order = speech?.current === seat && phase !== 'last_words' ? speechOrder(board,speech,events,gap,t) : '';
    const parts = [goal.trim(),t('speechQuick')];
    if (spoken) parts.push(t('speechSupplement'));
    if (reminder) parts.push(reminder);
    if (handoff) {
        if (spoken) parts.push(t('speechHandoff'));
        else parts.push(campaign ? t('yourTurnNormallyCallSpeak') : t('speakAndYield'));
    }
    prompt.task = parts.filter(Boolean).join(' ');
    // A generic request for a proposal conflicts with a defense or a short addendum.
    const intro = defense || spoken ? t('speechPublicChat') : t('chatTask');
    prompt.detail = [intro+order+goal.trimEnd(),spoken && t('speechSupplement'),reminder].filter(Boolean).join(' ');
    if (spoken) prompt.explosion = t('speechSaveExplosion');
    prompt.followUp = t('speechFollowUp');
    return prompt;
}

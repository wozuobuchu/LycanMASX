import { defaultText } from '../../i18n/index.ts';
import type { Action, Board, Fields } from '../../protocol/messages.ts';

// A missed duel resumes the same round with a new order starting at the interrupted seat.
function beforeSpeechResumed(board: Board, events: Fields[], firstWindow: string) {
    const turns: {id: string; seat: number}[] = [];
    const start = events.findIndex(e => e.event === 'window_opened' && e.window_id === firstWindow);
    for (let i = start - 1; i >= 0; i--) {
        const event = events[i];
        if (BigInt.asUintN(64,BigInt(String(event.seq))+1n) !== BigInt(String(events[i+1].seq))) break;
        if (event.event === 'vote_result' && event.result === 'pk') return {turns:turns.reverse(), knownStart:true};
        if (event.event !== 'window_opened') continue;
        if (event.phase === board.phase && event.day === board.day && event.night === board.night && typeof event.speaker === 'number') {
            turns.push({id:String(event.window_id),seat:event.speaker});
        } else if (event.day !== board.day || event.night !== board.night ||
            !['last_words','death_skill','badge_transfer'].includes(String(event.phase))) {
            return {turns:turns.reverse(), knownStart:true};
        }
    }
    return {turns:turns.reverse(), knownStart:false};
}
export function speechProgress(board: Board, speech: NonNullable<Board['speech']>, events: Fields[], historyGap: boolean, t = defaultText) {
    if (board.phase === 'last_words') return t('giveYourLastWords');
    const firstWindow = BigInt(board.window_id) - BigInt(speech.index);
    const canResume = board.phase === 'day_speech' || (board.phase === 'tie_speech' && board.vote?.kind === 'exile');
    const before = canResume ? beforeSpeechResumed(board,events,String(firstWindow)) : {turns:[], knownStart:true};
    const prefixUnknown = !before.knownStart && board.configuration.deck.knight > 0;
    const current = speech.order.slice(0,speech.index+1).map((seat,i) => ({
        id:String(firstWindow + BigInt(i)), seat,
    }));
    const windows = [...before.turns,...current].map(({id,seat}) => ({
        id, seat, spoke:false, complete:false,
    }));
    const byId = new Map(windows.map(window => [window.id,window]));
    let open: typeof windows[number] | undefined;
    let lastSeq: bigint | undefined;
    for (const event of events) {
        const seq = BigInt(String(event.seq));
        if (lastSeq === undefined || BigInt.asUintN(64,lastSeq+1n) !== seq) open = undefined;
        lastSeq = seq;
        if (event.event === 'window_opened') {
            const window = byId.get(String(event.window_id));
            const matches = window && event.speaker === window.seat && event.phase === board.phase &&
                event.day === board.day && event.night === board.night;
            if (open) open.complete = true;
            open = matches ? window : undefined;
        } else if (event.event === 'chat' && event.channel === 'game') {
            const window = byId.get(String(event.window_id));
            if (window && window.seat === event.seat) window.spoke = true;
        }
    }
    // With a truncated prefix the first visible speaker may already have spoken before the duel.
    if (prefixUnknown) windows[0].complete = false;
    const order = [...new Set([...before.turns.map(w => w.seat), ...speech.order])];
    const index = order.indexOf(speech.current);
    const prior = order.slice(0,index).map(seat => {
        const parts = windows.filter(w => w.seat === seat);
        return {seat, spoke:parts.some(w => w.spoke), complete:parts.every(w => w.complete)};
    });
    const skipped = prior.filter(w => w.complete && !w.spoke).map(w => w.seat);
    const seats = (group: number[]) => group.map(seat => t('seatNumber', {seat})).join(t('listSeparator'));
    const gapNote = historyGap || prefixUnknown || prior.some(w => !w.complete) ? t('incompleteRecords') : '';
    const past = skipped.length ? t('skipped', {seats:seats(skipped), gap:gapNote}) :
        prefixUnknown || prior.some(w => !w.complete && !w.spoke) ? t('skipRecordsIncomplete') : t('noSkips', {gap:gapNote});
    const remaining = order.slice(index+1);
    const scope = prefixUnknown ? t('visibleSpeakingOrder') : t('speakingOrder');
    const sequence = order.map(seat => t('seatNumber', {seat})).join(' → ');
    let task = t('speechSequence', {scope, order:sequence, index:index + 1, count:order.length}) + past;
    task += remaining.length ? t('stillToSpeak', {seats:seats(remaining)}) : t('noFurtherSpeakers');
    if (speech.next === null && board.sheriff === speech.current)
        task += t('asSheriffSpeakingLastRecommend');
    return task;
}

export function speechTask(actions: Action[], speaker: Board['speaker'], seat: number, t = defaultText) {
    if (speaker == null) return '';
    if (speaker !== seat) return actions.some(a => a.action === 'wait')
        ? t('seatIsSpeakingWhileListening', {seat:speaker}) : '';
    if (!actions.some(a => a.action === 'end_speech')) return '';
    if (actions.some(a => a.action === 'game_chat' && a.channel === 'game'))
        return t('yourTurnNormallyCallSpeak');
    return t('youMayYieldNowIf');
}

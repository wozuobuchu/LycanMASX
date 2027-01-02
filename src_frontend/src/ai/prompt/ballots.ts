import { follows } from '../../protocol/history.ts';
import { isId, object, type Fields } from '../../protocol/messages.ts';
import { periodOf } from '../../protocol/period.ts';

function seat(value:unknown):value is number {
    return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function publicVotes(votes:unknown[]) {
    const cast = [], abstained = [], pending = [];
    for (const vote of votes) {
        if (!object(vote) || !seat(vote.seat)) continue;
        const {target,submission,weight} = vote;
        if (submission === 'cast' && seat(target)) cast.push({seat:vote.seat,target,weight});
        if (submission === 'abstained') abstained.push(vote.seat);
        if (submission === 'pending') pending.push(vote.seat);
    }
    return {cast,abstained,pending};
}

type Ballot = {
    day:number | null; window:string; kind:'exile'|'sheriff'; round:0|1; revote?:boolean;
    result?:string; seats?:number[]; crow?:{target:number; extra_votes:number}[];
} & Partial<ReturnType<typeof publicVotes>>;

/** Read only public rulings before history is clipped. Choice windows can delay
 * publication, so each result belongs to its explicit window, never the latest one. */
export function ballotHistory(events:Fields[], openVotes:boolean, gap:boolean) {
    const windows = new Map<string,{day:number; phase:string}>();
    const ballots = new Map<string,Ballot>();
    const interruptions:Fields[] = [];
    const exileDays = new Set<number>();
    const restarted = new Set<number>();
    let lastSeq:string | undefined, active:string | undefined, exileWindow:string | undefined;
    let explosion:Fields | undefined;
    let incomplete = gap;
    for (const event of events) {
        const {window_id:window,seq,skill,actor,round} = event;
        if (!isId(seq) || !follows(seq,lastSeq ?? '0')) {
            incomplete = true;
            active = exileWindow = undefined;
        }
        lastSeq = isId(seq) ? seq : undefined;
        // A protected exploder keeps the day alive. Only a public death in this resolution confirms it.
        if (event.event === 'death' && explosion && !incomplete && event.seat === explosion.actor) {
            explosion.noExileVote = true;
            explosion = undefined;
        }
        if (event.event === 'window_opened') {
            explosion = undefined;
            const {day,night,phase} = event;
            // The shared timeline also marks conflicting dates or phases as unknown.
            if (!isId(window) || event.period === null || !periodOf(event) || typeof phase !== 'string') {
                incomplete = true;
                active = exileWindow = undefined;
                continue;
            }
            active = window;
            if (typeof day !== 'number' || day !== night) continue;
            windows.set(window,{day,phase});
            if (phase === 'exile_vote') exileWindow = window;
            // A window without eligible actions can be skipped without an opening event.
            if (phase === 'exile_vote' || phase === 'before_exile' || phase === 'after_vote') exileDays.add(day);
            continue;
        }
        const ruling = event.event === 'vote_result' || event.event === 'crow_votes_added' ||
            event.event === 'ballots' && openVotes;
        const restart = event.event === 'public_skill_used' && skill === 'restart_vote';
        if (!isId(window)) {
            if (ruling || restart) incomplete = true;
            continue;
        }
        const opening = windows.get(window);
        const day = opening?.day ?? null;
        if ((ruling || restart) && day === null) incomplete = true;
        if (event.event === 'explosion_invitation' && seat(event.target)) {
            interruptions.push({day,window,phase:opening?.phase,skill:'induce_explosion',target:event.target});
            continue;
        }
        const induced = event.event === 'induced_explosion';
        const ordinary = event.event === 'public_skill_used' && (skill === 'self_destruct' || skill === 'self_destruct_attack');
        if (seat(actor) && (ordinary || induced)) {
            const phase = opening?.phase;
            const row = induced ? {day,window,phase,skill:'induced_explosion',actor,target:event.target} : {day,window,phase,skill,actor};
            interruptions.push(row);
            // The event proves acceptance even if its opening was lost. Inferring a skipped vote needs both.
            if (induced && phase !== 'induced_explosion') incomplete = true;
            if ((induced || phase === 'day_speech') && active === window && !incomplete && day !== null && !exileDays.has(day))
                explosion = row;
            continue;
        }
        if (event.event === 'public_skill_used' && seat(actor)) {
            if (restart) {
                if (day !== null) {
                    restarted.add(day);
                    exileDays.add(day);
                }
                const voidedWindow = exileWindow && windows.get(exileWindow)?.day === day ? exileWindow : undefined;
                interruptions.push({day,window,skill,actor,voidedWindow});
                // A restart discards unpublished choices and starts another round zero.
                if (voidedWindow) ballots.delete(voidedWindow+'#exile#0');
            } else if (skill === 'duel' || skill === 'awakened_duel')
                interruptions.push({day,window,phase:opening?.phase,skill,actor});
            continue;
        }
        if (!ruling) continue;
        const kind = event.event === 'crow_votes_added' ? 'exile' : event.kind;
        if ((kind !== 'exile' && kind !== 'sheriff') || (round !== 0 && round !== 1)) continue;
        if (kind === 'exile' && day !== null) exileDays.add(day);
        const key = window+'#'+kind+'#'+round;
        const ballot:Ballot = ballots.get(key) ?? {day,window,kind,round,
            revote:kind === 'exile' && day !== null && restarted.has(day) && round === 0 || undefined};
        if (event.event === 'ballots' && Array.isArray(event.votes))
            Object.assign(ballot,publicVotes(event.votes));
        if (event.event === 'vote_result' && typeof event.result === 'string' && Array.isArray(event.seats)) {
            ballot.result = event.result;
            ballot.seats = event.seats.filter(seat);
        }
        if (event.event === 'crow_votes_added' && seat(event.target) && typeof event.extra_votes === 'number')
            (ballot.crow ??= []).push({target:event.target,extra_votes:event.extra_votes});
        ballots.set(key,ballot);
    }
    if (ballots.size || interruptions.length)
        return {ballots:[...ballots.values()],interruptions,incomplete:incomplete || undefined};
}

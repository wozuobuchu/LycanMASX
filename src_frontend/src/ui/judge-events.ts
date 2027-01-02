import { localized, t } from '../i18n/ui.ts';
import type { Glyph } from '../data/game-art';
import { skillDecision } from '../data/skill-decisions.ts';
import { roles, type RoleId } from './catalog.ts';
import { identifiesMerchantDonor, isId, object, type Fields } from '../protocol/messages.ts';
import { periodOf, type Period } from '../protocol/period.ts';
import { actions, choices, factions, outcomeNames, phaseNames, roleName, seatList, seatName, skillName, sourceName, voteTitle } from './game-labels.ts';

type Motion = 'window' | 'night' | 'sunrise' | 'speech' | 'out' | 'reveal' | 'skill' |
    'duel' | 'shot' | 'burst' | 'shield' | 'revote' | 'sweep' | 'return' | 'delay' |
    'ballots' | 'verdict' | 'badge' | 'transfer' | 'discard' | 'end' | 'knowledge';
export type Bulletin = {
    text: string; motion: Motion; glyph: Glyph; seats: number[];
    period?: Period; phase?: string; windowId?: string;
    role?: RoleId; votes?: [number,number][];
};
export { periodOf, type Period };

function seats(...values: unknown[]): number[] {
    return [...new Set(values.filter((v): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0))];
}
const seat = (n: unknown) => t('fullSeat', {seat:seatName(n)});
const listed = (values: number[]) => values.length > 2 ? t('listedSeats', {seats:values.join(' ')}) : values.map(seat).join(' ');
function cue(text: string, motion: Motion, glyph: Glyph, affected: number[] = []): Bulletin {
    return {text, motion, glyph, seats: affected};
}

const phaseGlyphs: Record<string, Glyph> = {
    sheriff_signup:'signup', sheriff_vote:'vote', exile_vote:'vote', tie_vote:'vote', badge_transfer:'signup',
    night_actions:'night', night_resolution:'night', dawn:'day', dealing:'deck', death_skill:'out', speech_order:'speaking',
    duel_pursuit:'awakened_duel', induced_explosion:'induce_explosion', dream_execution:'awakened_dream',
};
const skillEffects: Record<string, [Motion, Glyph]> = {
    duel:['duel','duel'], shoot:['shot','shoot'], awakened_shoot:['shot','awakened_shoot'],
    awakened_duel:['duel','awakened_duel'],
    self_destruct:['burst','self_destruct'], self_destruct_attack:['burst','self_destruct_attack'],
    exile_immunity:['shield','protect'], awakened_exile_immunity:['shield','protect'], delay_elimination:['delay','clock'],
    restart_vote:['revote','restart_vote'], patrol:['sweep','patrol'], retaliate_against_voters:['return','retaliate_against_voters'],
};
const verdicts: Record<string,string> = localized({
    elected:'electedSheriff', exile_selected:'exileTarget', pk:'tiebreak', no_sheriff:'noSheriff', no_exile:'noExile',
});
const badgeLoss: Record<string,string> = localized({
    discarded:'badgeDiscarded', timeout:'timeoutBadgeLost', departure:'holderLeftBadgeLost',
    lost_vote_right:'voteLostBadgeLost', unclaimed:'noWinnerBadgeLost', election_cancelled:'cancelledBadgeLost',
});
type Describe = (event: Fields, previous?: Period) => Bulletin;
const catalog: Record<string, Describe> = {
    window_opened(m, previous) {
        const phase = String(m.phase), period = periodOf(m);
        const caption = {phase, period, windowId: isId(m.window_id) ? m.window_id : undefined};
        const speakers = seats(m.speaker);
        let text = phaseNames[phase] ?? t('newTurn');
        if (speakers.length) text += ' ' + listed(speakers);
        if (period && previous && period !== previous) {
            const night = period.startsWith('night/');
            return {...cue(t('phaseIntro', {number:night ? m.night : m.day, period:night ? t('nightLabel') : t('dawnLabel'), phase:text}),
                night ? 'night' : 'sunrise', night ? 'night' : 'day', speakers), ...caption};
        }
        return {...cue(text, speakers.length ? 'speech' : 'window', speakers.length ? 'speaking' : phaseGlyphs[phase] ?? 'judge', speakers), ...caption};
    },
    death: m => cue(t('seatEliminated', {seat:seat(m.seat)}), 'out', 'out', seats(m.seat)),
    bear_result: m => cue(t('dayNumber', {day:m.day}) + ' · ' + t(m.roared ? 'bearRoared' : 'noRoar'), 'skill', 'day'),
    explosion_invitation: m => cue(t('explosionInvited', {target:seat(m.target)}), 'skill', 'induce_explosion', seats(m.target)),
    induced_explosion: m => cue(t('explosionAccepted', {actor:seat(m.actor), target:seat(m.target)}),
        'burst', 'induce_explosion', seats(m.actor,m.target)),
    card_revealed(m) {
        const known = typeof m.role === 'string' && Object.hasOwn(roles, m.role);
        return {...cue(t('reveals', {seat:seat(m.seat), role:roleName(m.role)}), 'reveal', 'hand', seats(m.seat)),
            role: known ? m.role as RoleId : undefined};
    },
    public_skill_used(m) {
        if (m.skill === 'awakened_charm')
            return cue(seat(m.actor) + ' · ' + t('substitution', {skill:skillName(m.skill)}), 'shield', 'awakened_charm', seats(m.actor));
        const targets = Array.isArray(m.targets) ? seats(...m.targets) : [];
        const [motion, glyph] = Object.hasOwn(skillEffects, String(m.skill)) ? skillEffects[String(m.skill)] : ['skill', 'judge'] as const;
        const text = t('uses', {actor:seat(m.actor), skill:skillName(m.skill), targets:targets.length ? t('targetSuffix', {seats:listed(targets)}) : ''});
        return cue(text, motion, glyph, seats(m.actor, ...targets));
    },
    ballots(m) {
        const affected: unknown[] = [];
        const votes: [number,number][] = [];
        if (Array.isArray(m.votes)) {
            for (const vote of m.votes) {
                if (!vote || typeof vote !== 'object') continue;
                affected.push(vote.seat);
                if (vote.submission === 'cast') {
                    affected.push(vote.target);
                    const [from] = seats(vote.seat), [to] = seats(vote.target);
                    if (from !== undefined && to !== undefined) votes.push([from,to]);
                }
            }
        }
        const title = voteTitle(m.kind,m.round);
        return {...cue(t('ballots', {title}), 'ballots', 'vote', seats(...affected)), votes};
    },
    crow_votes_added(m) {
        return cue(t('crow', {kind:m.round ? t('exileTie') : t('exile'), target:seat(m.target), votes:m.extra_votes}), 'ballots', 'crow_curse', seats(m.target));
    },
    vote_result(m) {
        const targets = Array.isArray(m.seats) ? seats(...m.seats) : [];
        const result = verdicts[String(m.result)] ?? t('voteResult');
        return cue([result, listed(targets)].filter(Boolean).join(' '), 'verdict', m.result === 'elected' ? 'signup' : 'vote', targets);
    },
    badge_changed(m) {
        const affected = seats(m.previous, m.holder);
        if (m.holder == null) return cue([listed(affected), badgeLoss[String(m.reason)] ?? t('badgeLost')].filter(Boolean).join(' '), 'discard', 'withdraw', affected);
        if (m.previous != null) return cue(t('passesBadgeTo', {from:seat(m.previous), to:seat(m.holder)}), 'transfer', 'signup', affected);
        return cue(t('takesBadge', {seat:seat(m.holder)}), 'badge', 'signup', affected);
    },
    game_ended(m) {
        const winners = Array.isArray(m.winning_factions) ? m.winning_factions.map(id => factions[String(id)]).filter(Boolean) : [];
        const text = m.reason === 'victory' ? (winners.length ? t('win', {winners:winners.join(' ')}) : t('gameDecided')) :
            outcomeNames[String(m.reason)] ?? t('gameEnded');
        return cue(text, 'end', 'deck');
    },
};

export function judgeEvent(event: Fields, previous?: Period): Bulletin | undefined {
    const key = String(event.event);
    if (Object.hasOwn(catalog, key)) return catalog[key](event, previous);
}

function skillChoiceText(record: Fields) {
    const origin = object(record.source) ? record.source.origin : undefined;
    const parts = [(origin && origin !== 'role' ? t('skillOrigin', {origin:sourceName(origin)}) : '') + skillName(record.skill)];
    if (Array.isArray(record.targets) && record.targets.length) parts.push(t('target', {seats:seatList(record.targets)}));
    if (record.selected_skill) parts.push(t('gift', {skill:skillName(record.selected_skill)}));
    if (Array.isArray(record.helpers) && record.helpers.length) parts.push(t('invite', {helpers:seatList(record.helpers)}));
    if (typeof record.direction === 'string') parts.push(choices[record.direction] ?? record.direction);
    return parts.join(t('clauseSeparator'));
}

/** Describe the server's current private submission independently of the last transport receipt. */
export function submissionText(row: Fields): string {
    switch (row.action) {
        case 'use_skill': return skillChoiceText(row);
        case 'vote': return row.target === null ? t('abstain') : t('voteFor', {seat:seatName(row.target)});
        case 'sheriff_candidacy': return row.standing ? t('stood') : t('notRunning');
        case 'decision': return t('inviteAnswer', {id:row.decision_id, choice:row.choice === 'reject' ? t('reject') : choices[String(row.choice)] ?? row.choice});
        default: return actions[String(row.action)] ?? String(row.action);
    }
}

/** Only current private submissions can supply targets. A formal withdrawal has no submission row. */
export function turnResult(phase: string, submitted: Fields[], acceptedKey?: string) {
    if (acceptedKey==='sheriff_candidacy' && (phase==='sheriff_speech' || phase==='tie_speech'))
        return {title:t('withdrawn'),hint:t('waitingOnCandidates')};
    if (!submitted.length) return;
    if (submitted.length>1) return {title:t('actionsSent', {count:submitted.length}),hint:t('seeSentThisTurnFor')};
    const row=submitted[0];
    switch (row.action) {
        case 'vote':
            return {title:row.target===null ? t('abstained') : t('voted', {seat:seatName(row.target)}),hint:t('waitingForVotes')};
        case 'sheriff_candidacy':
            return {title:row.standing ? t('running') : t('declined'),hint:t('waitingForSignupToClose')};
        case 'use_skill': {
            const targets=Array.isArray(row.targets) ? row.targets : [];
            const inspect=row.skill==='inspect_alignment' || row.skill==='inspect_role';
            const title=inspect && targets.length===1 ? t('checking', {seat:seatName(targets[0])}) : t('submittedSkill', {skill:skillName(row.skill)});
            const hint=targets.length && !inspect ? t('target', {seats:seatList(targets)}) : phase==='night_actions' ? t('waitingForNightEnd') : t('waitingForTurnEnd');
            return {title,hint};
        }
        case 'decision': return {title:t('answered'),hint:submissionText(row)};
        case 'pass': return {title:t('passed'),hint:t('waitingForTurnEnd')};
        default: return {title:t('sent'),hint:submissionText(row)};
    }
}

function decisionText(record: Fields, when: string) {
    const {phase, choice} = record;
    const answer = (title:string, label:string) =>
        t(choice === 'timeout' ? 'decisionTimeoutRecord' : 'decisionRecord', {when, phase:title, choice:label});
    if (phase === 'speech_order' && (choice === 'clockwise' || choice === 'counterclockwise' || choice === 'timeout'))
        return answer(phaseNames[phase], choices[choice === 'timeout' ? 'clockwise' : choice]);
    if (choice !== 'accept' && choice !== 'reject' && choice !== 'timeout') return t('newPrivateRecord');
    if (phase === 'collaboration') {
        const invite = t('teamInvite', {target:seatName(record.target), id:record.decision_id});
        const reply = choice === 'timeout' ? t('noReplyInTime') : t(choice);
        return when + [invite, t('invitedHelpers', {helpers:seatList(record.helpers)}), reply].join(' · ');
    }
    if (choice !== 'accept' && (phase === 'death_skill' || phase === 'before_exile' || phase === 'after_vote' || phase === 'alchemy'))
        return answer(typeof record.skill === 'string' ? skillName(record.skill) : phaseNames[phase], t('pass'));
    const decision = skillDecision(String(phase));
    if (!decision) return t('newPrivateRecord');
    const text = answer(t(decision.title), t(choice === 'accept' ? decision.accept : decision.reject));
    return Array.isArray(record.targets) && record.targets.length ? text + ' · ' + t('target',{seats:seatList(record.targets)}) : text;
}

export function knowledgeText(record: Fields): string {
    const period = periodOf(record);
    const when = period ? (period.startsWith('night/') ? t('nightNumber', {night:record.night}) : t('dayNumber', {day:record.day})) + ' · ' : '';
    const target = seatName(record.target);
    const faction = factions[String(record.faction)] ?? record.faction;
    if (record.kind === 'dream_activity' && typeof record.acted === 'boolean')
        return t(record.acted ? 'dreamActed' : 'dreamIdle',{when,target});
    if (record.kind === 'converted') return t('joinedWolves',{when});
    if (record.kind === 'team_vote_acquired') return when + t(record.lost_skills ? 'packVoteReplacedSkills' : 'packVoteAcquired');
    if (record.kind === 'inheritance') return t('inheritedIdentity', {when, target, role:roleName(record.role), faction});
    if (record.kind === 'skill_triggered' && record.skill === 'awakened_charm')
        return when + t('substitution', {skill:skillName(record.skill)});
    if (record.kind === 'skill_received') return t('oneUseGift', {when, skill:skillName(record.skill)});
    if (record.kind === 'skill_acquired' && object(record.source)) {
        const source = record.source;
        const origin = sourceName(source.origin);
        const from = typeof source.seat === 'number' && !identifiesMerchantDonor(record)
            ? t('skillSourceSeat', {seat:seatName(source.seat)}) : '';
        return when + [t('acquiredSkill', {skill:skillName(record.skill)}), origin, from,
            t(record.duration === 'night' ? 'nightOnly' : 'permanentSkill')].filter(Boolean).join(' · ');
    }
    if (record.kind === 'alchemy_wound')
        return when + t('packTarget', {seats:record.target === null ? t('noHit') : target});
    if (record.kind === 'witch_wounds' && Array.isArray(record.targets))
        return when + (record.targets.length ? t('hit', {seats:seatList(record.targets)}) : t('noHit'));
    if (record.kind === 'skill_choice') return t(record.automatic ? 'randomSkillChoice' : 'skillRecord', {when, skill:skillChoiceText(record)});
    if (record.kind === 'decision_choice') return decisionText(record, when);
    if (record.kind === 'cooperative_poison_result')
        return t('jointPoisonOn', {when, target, result:record.approved ? t('approved') : t('denied')});
    if (typeof record.role === 'string' && record.faction != null)
        return t('knownRoleFaction', {when, target, role:roleName(record.role), faction});
    if (typeof record.role === 'string') return t('knownRole', {when, target, role:roleName(record.role)});
    if (record.faction != null) return t('knownFaction', {when, target, faction});
    if (typeof record.paired_target === 'number' && typeof record.contains_wolf === 'boolean')
        return t('pairResult', {when, target, pair:seatName(record.paired_target), result:record.contains_wolf ? t('includeAWolf') : t('haveNoWolves')});
    return t('newPrivateRecord');
}

export function privateKnowledge(event: Fields): Bulletin | undefined {
    // The action card acknowledges the choice. Keep it in private history without delaying the actual result.
    if (event.event !== 'knowledge' || event.kind === 'decision_choice') return;
    if (event.kind === 'skill_choice')
        return event.automatic ? cue(knowledgeText(event), 'knowledge', 'judge', Array.isArray(event.targets) ? seats(...event.targets) : []) : undefined;
    if (event.kind === 'skill_acquired') return cue(knowledgeText(event), 'knowledge', 'hand');
    if (event.kind === 'team_vote_acquired') return cue(knowledgeText(event), 'knowledge', 'wolf_attack');
    if (event.kind === 'alchemy_wound') return cue(knowledgeText(event), 'knowledge', 'alchemical_antidote', seats(event.target));
    if (event.kind === 'inheritance') return cue(knowledgeText(event), 'knowledge', 'choose_idol', seats(event.target));
    if (event.kind === 'skill_triggered') return cue(knowledgeText(event), 'knowledge', 'awakened_charm');
    if (event.kind === 'skill_received') return cue(knowledgeText(event), 'knowledge', 'grant_skill');
    if (event.kind === 'converted') return cue(knowledgeText(event), 'knowledge', 'convert_neighbor');
    if (event.kind === 'dream_activity') return cue(knowledgeText(event), 'knowledge', 'awakened_dream', seats(event.target));
    const affected = seats(event.target, event.paired_target, ...(Array.isArray(event.targets) ? event.targets : []));
    const glyph = event.kind === 'witch_wounds' ? 'wolf_attack' :
        event.kind === 'cooperative_poison_result' ? 'cooperative_poison' : 'inspect_role';
    return cue(knowledgeText(event), 'knowledge', glyph, affected);
}

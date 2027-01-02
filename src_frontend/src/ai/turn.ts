import { Language, type Translate } from '../i18n/index.ts';
import { promptTranslator, type PromptTranslate } from '../i18n/prompts.ts';
import { object, type Action, type Board, type Fields, type Pair } from '../protocol/messages.ts';
import type { HistoryEntry, Waters } from '../protocol/history.ts';
import type { EvidenceFrame } from '../protocol/snapshot-evidence.ts';
import { toolName } from './action-adapter.ts';
import { promptHistory, type Memory } from './context/history.ts';
import { recallVisible, type recallPage } from './context/recall.ts';
import { fields, handFields, anonymousGift, publicTable, visibleKnowledge } from './context/visibility.ts';
import { promptEvidence } from './context/feedback.ts';
import type { RecallLog } from './context/recall-log.ts';
import { instanceRule, promptOptions, wolfTactics } from './prompt/options.ts';
import { ballotHistory } from './prompt/ballots.ts';
import { speechPrompt } from './prompt/speech.ts';
import { decisionProgress, pendingCommands } from './prompt/progress.ts';
import type { RequestTiming } from './seat-state.ts';
import type { Note } from '../storage/notebook.ts';
import { orderedDeck, skillIndex, catalogFor, type RoleId, victoryObjective, type SkillId } from '../data/catalog.ts';
import { electionExplosionRule } from '../data/sheriff-badge.ts';

function deckGuide(deck:Record<string,number>, {roleGuides,skills}:ReturnType<typeof catalogFor>) {
    const roles = roleGuides.filter(([role]) => deck[role] > 0);
    const native = new Set(roles.flatMap(([,guide]) => guide.nativeSkills));
    const entries = skillIndex.keys.filter(id => native.has(id)).map(id => {
        const {name,trigger,brief} = skills[id];
        return [id,`【${name}·${trigger}】${brief}`];
    });
    return {roles:Object.fromEntries(roles),skills:Object.fromEntries(entries)};
}

function focus(actions:Action[], board:Board, t:Translate) {
    if (actions.some(a => a.action === 'vote'))
        return board.vote?.kind === 'sheriff' || board.phase === 'sheriff_vote' ? t('electSheriff') : t('exileBallot');
    if (actions.some(a => a.action === 'decision')) return t('answerDecisions');
    if (actions.some(a => a.action === 'use_skill')) return t('chooseSkills');
    return t('turnTask');
}

function knowledgeGuide(reports:Fields[], t:PromptTranslate) {
    if (!reports.length) return;
    const kinds = new Set(reports.map(record => record.kind));
    const decisions = new Set(reports.filter(record => record.kind === 'decision_choice').map(record => record.phase));
    return [
        t('knowledgeGuide'),
        decisions.size > 0 && t('decisionKnowledgeGuide'),
        decisions.has('speech_order') && t('speechOrderGuide'),
        decisions.has('collaboration') && t('collaborationGuide'),
        (decisions.has('dream_execution') || kinds.has('dream_activity')) && t('dreamKnowledgeGuide'),
        reports.some(record => record.kind === 'skill_choice' && record.automatic) && t('automaticChoiceGuide'),
        kinds.has('alchemy_wound') && t('alchemyWoundGuide'),
        kinds.has('skill_acquired') && t('acquiredSkillGuide'),
        kinds.has('team_vote_acquired') && t('packVoteGuide'),
        kinds.has('inheritance') && t('inheritanceGuide'),
        kinds.has('skill_triggered') && t('triggeredSkillGuide'),
    ].filter(Boolean).join(' ');
}

type Observation = {
    language?:Language;
    pair:Pair;
    actions:Action[];
    rows:HistoryEntry[];
    gap:boolean;
    remaining:number;
    recall:string;
    feedback:unknown;
    previous?:Waters;
    notes?:Note[];
    recalledSnapshots?:EvidenceFrame[];
    page?:ReturnType<typeof recallPage>;
    noteStatus?:string;
    recallLog?:RecallLog;
    recentEvents?:Memory[];
    timing?:RequestTiming;
    passive?:boolean;
    publicSpeechAccepted?:boolean;
    windowRemainingMs?:number;
    requestsRemaining?:number;
    firstRequest?:boolean;
};

export function observation({pair, actions, rows, gap, remaining, recall, feedback, previous = {}, notes = [],
    language = Language.Simplified, recalledSnapshots, noteStatus, recallLog, recentEvents, windowRemainingMs, requestsRemaining,
    page:recalled,timing,passive,publicSpeechAccepted,firstRequest,
}:Observation) {
    const t = promptTranslator(language);
    const catalog = catalogFor(language);
    const {skills,roles} = catalog;
    const board = pair.room.current_game!;
    const hand = pair.self.current_game!;
    const knowledge = hand.knowledge?.map(visibleKnowledge);
    const {history,memory,publicEvents} = promptHistory(rows,board.participants,previous,!!recall && !recalled,board);
    const page = recalled ?? (recall ? recallVisible(memory,recall,undefined,recalledSnapshots,language) : undefined);
    const isWolf = hand.faction === 2;
    const converted = isWolf && hand.knowledge?.some(record => record.kind === 'converted');
    const role = hand.role as RoleId;
    const objective = victoryObjective(role, hand.faction, !converted && hand.idol != null && hand.dealt_role !== 'awakened_lonely_maiden', board.configuration.rules.victory,t);
    const deck = orderedDeck(board.configuration.deck);
    const listening = passive ?? (board.speaker != null && board.speaker !== hand.seat);
    const pending = pendingCommands(feedback,board.window_id);
    // The filtered menu can reopen a submitted attack after its target leaves.
    const attack = isWolf && !listening && !pending.blocking && board.phase === 'night_actions' && board.night_step === 'wolves'
        ? actions.find(a => a.action === 'use_skill' && a.skill === 'wolf_attack' && a.skill_instance_id &&
            a.candidates?.some(seat => seat !== null)) : undefined;
    const speech = speechPrompt({board,seat:hand.seat,role,actions,events:publicEvents,gap,passive:listening,
        pending:pending.current,acknowledged:publicSpeechAccepted,feedback},t);
    const options = promptOptions(pair,actions,publicEvents,gap,attack,speech,t);
    // Each full effect belongs to the first available tool or, without one, the first held instance.
    const explained = new Set(options.flatMap(a => a.skill ? [a.skill] : []));
    const roster = board.participants.map(p => ({seat:p.seat, user_id:p.user_id, name:p.display_name, alive:p.alive, revealed:p.role}));
    const ownSkills = Array.isArray(hand.skills) ? hand.skills.filter(object)
        .sort((a,b) => skillIndex.compare(String(a.skill),String(b.skill))).map(instance => {
            const id = instance.skill as SkillId;
            const state = fields(anonymousGift(instance),['skill_instance_id','skill','source','remaining','used_targets','previous_targets','last_used_night','enhanced']);
            const modifier = instanceRule(instance,t);
            if (modifier && !options.some(a=>a.action==='use_skill' && a.skill_instance_id===instance.skill_instance_id))
                state.modifier = modifier.trimEnd();
            if (explained.has(id) || !skills[id]) return state;
            explained.add(id);
            const {name,trigger,effect} = skills[id];
            return {...state,name,trigger,rule:effect};
        }) : [];
    const {needsGuide,...evidence} = promptEvidence({history,feedback,recall,page,recalledSnapshots,recallLog,recentEvents,window:board.window_id});
    const progress = decisionProgress(t,{
        timing,log:recallLog,options,gap,requestsRemaining,remainingMs:remaining,
        packAttack:!!attack,night:board.phase === 'night_actions',blocked:listening || pending.any,
        firstRequest,speech,feedback,window:board.window_id,
        newEvents:previous.public !== undefined || previous.private !== undefined
            ? history.reduce((sum,stream) => sum+stream.newCount,0) : undefined,
    });
    const task = attack ? t('packAttack',{tool:toolName(attack)}) : speech.task ?? focus(actions,board,t);
    const showPlaybook = !attack && !speech.defense;
    return JSON.stringify({
        task:[task,progress.hint].filter(Boolean).join(' '), objective,
        clock:{day:board.day,night:board.night,phase:board.phase,step:board.night_step,window:board.window_id,
            remainingMs:Math.max(0,Math.round(remaining)),windowRemainingMs:windowRemainingMs === undefined ? undefined : Math.max(0,Math.round(windowRemainingMs)),requestsRemaining,
            ...progress.clock},
        roleRule:converted ? t('convertedSkills') : roles[role]?.summary,
        referencePlay:showPlaybook && !converted ? speech.referencePlay ?? roles[role]?.play : undefined,
        configuration:{...board.configuration, deck:Object.fromEntries(deck)},
        wolfTactics:showPlaybook && isWolf && actions.some(a => a.action === 'game_chat') ? wolfTactics(board.configuration,t) : undefined,
        deckGuide:deckGuide(board.configuration.deck,catalog), roster,
        electionRule: board.configuration.rules.sheriff ? electionExplosionRule(board.configuration.rules.sheriff_badge_explosion,language) : t('noBadge'),
        public:publicTable(board),
        ballotHistory:ballotHistory(publicEvents,board.configuration.rules.public_ballots === true,gap),
        private:{...fields(hand,handFields),skills:ownSkills,knowledge,submitted:hand.submitted?.map(anonymousGift)},
        chat:pair.self.chat, evidenceGuide:[t('evidenceGuide'),
            (typeof board.bear_roared === 'boolean' || publicEvents.some(event => event.event === 'bear_result')) && t('bearGuide'),
            publicEvents.some(event => event.event === 'public_skill_used' && event.skill === 'awakened_charm') && t('substitutionGuide'),
        ].filter(Boolean).join(' '),
        knowledgeGuide:knowledgeGuide(knowledge ?? [],t),
        observedWindowGuide:needsGuide ? t('observedWindowGuide') : undefined,
        ...evidence, historyGap:gap, notes, noteStatus:noteStatus ?? t('ready'), options,
    });
}

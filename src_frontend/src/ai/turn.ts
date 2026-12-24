import { object, type Action, type Pair } from '../protocol/messages.ts';
import type { HistoryEntry, Waters } from '../protocol/history.ts';
import type { EvidenceFrame } from '../protocol/snapshot-evidence.ts';
import { relevantChat } from './context/basis.ts';
import { promptHistory } from './context/history.ts';
import { recallVisible, type recallPage } from './context/recall.ts';
import { fields, handFields, anonymousGift, publicTable } from './context/visibility.ts';
import { feedbackHasPage, promptFeedback } from './context/feedback.ts';
import { promptOptions, wolfTactics } from './prompt/options.ts';
import { speechTask } from './prompt/speech.ts';
import { evidenceGuide, observedWindowGuide } from './prompt/system.ts';
import type { Note } from '../storage/notebook.ts';
import { orderedDeck, roleIndex, skillIndex, roles, type RoleId, victoryObjective, skills, type SkillId } from '../data/catalog.ts';
import { electionExplosionRule } from '../data/sheriff-badge.ts';

const roleGuides = roleIndex.byId.map(role => {
    if (!role) return;
    const {name,summary,nativeSkills} = roles[role];
    return {role,name,summary,nativeSkills};
});

function deckGuide(entries: [string,number][]) {
    const inPlay = [];
    const ids = new Set<SkillId>();
    for (const [key,count] of entries) {
        const guide = roleGuides[roleIndex.id[key as RoleId]];
        if (!guide || count <= 0) continue;
        inPlay.push(guide);
        for (const id of guide.nativeSkills) ids.add(id);
    }
    const offered = [...ids].sort(skillIndex.compare);
    return {roles:inPlay, skills:Object.fromEntries(offered.map(id => [id,skills[id]]))};
}

type Observation = {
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
    batchesRemaining?:Record<string,number | null>;
};

export function observation({pair, actions, rows, gap, remaining, recall, feedback, previous = {}, notes = [],
    recalledSnapshots, noteStatus = '就绪', batchesRemaining,
    page:recalled,
}:Observation) {
    const board = pair.room.current_game!;
    const hand = pair.self.current_game!;
    const speech = board.speech?.current === hand.seat && actions.some(a => a.action === 'game_chat' && a.channel === 'game');
    const {history,memory,publicEvents} = promptHistory(rows,board.participants,previous,speech,!!recall && !recalled);
    const page = recalled ?? (recall ? recallVisible(memory,recall,undefined,recalledSnapshots) : undefined);
    const receipts = promptFeedback(feedback);
    const inFeedback = page && feedbackHasPage(receipts,recall,page);
    const isWolf = hand.faction === 2;
    // Earlier lines may have been omitted from the excerpt, but still guide this window's ballot.
    const packActed = isWolf && actions.some(a => a.skill === 'wolf_attack') &&
        (Array.isArray(hand.wolf_attack_votes) && hand.wolf_attack_votes.length > 0 ||
            rows.some(r => r.stream === 'private' && r.event.channel === 'faction' && relevantChat(pair,r.event)));
    const role = hand.role as RoleId;
    const objective = victoryObjective(role, hand.faction, hand.idol != null && hand.dealt_role !== 'awakened_lonely_maiden', board.configuration.rules.victory);
    const deck = orderedDeck(board.configuration.deck);
    const roster = board.participants.map(p => ({seat:p.seat, user_id:p.user_id, name:p.display_name, alive:p.alive, revealed:p.role}));
    const ownSkills = Array.isArray(hand.skills) ? hand.skills.filter(object)
        .sort((a,b) => skillIndex.compare(String(a.skill),String(b.skill))).map(instance => {
            const skill = skills[instance.skill as SkillId];
            return {
                ...fields(anonymousGift(instance),['skill_instance_id','skill','source','remaining','used_targets','previous_targets','last_used_night','enhanced']),
                name:skill?.name, trigger:skill?.trigger, rule:skill?.effect,
            };
        }) : [];
    return JSON.stringify({
        task:speechTask(actions,board.speaker,hand.seat) +
            '根据本席掌握的信息，完成当前行动。如有邀请，按 decision_id 分别答复。',
        evidenceGuide,
        objective, roleRule:roles[role]?.summary, referencePlay:roles[role]?.play, configuration:{...board.configuration, deck:Object.fromEntries(deck)},
        wolfTactics:isWolf ? wolfTactics(board.configuration) : undefined,
        deckGuide:deckGuide(deck), roster,
        electionRule: board.configuration.rules.sheriff ? electionExplosionRule(board.configuration.rules.sheriff_badge_explosion) : '本局未启用警长，没有警徽可吞。',
        clock:{day:board.day,night:board.night,phase:board.phase,step:board.night_step,window:board.window_id,remainingMs:Math.max(0,Math.round(remaining))},
        public:publicTable(board),
        private:{...fields(hand,handFields),skills:ownSkills,knowledge:hand.knowledge?.map(anonymousGift),submitted:hand.submitted?.map(anonymousGift)},
        chat:pair.self.chat, history, historyGap:gap, notes, noteStatus, batchesRemaining,
        observedWindowGuide,
        recalled:inFeedback ? undefined : page?.entries,
        recalledSnapshots:inFeedback && page?.snapshots ? undefined : page?.snapshots ?? recalledSnapshots,
        recallPage:page ? {query:recall,hasEarlier:!!page.next,nextBefore:page.next} : undefined, feedback:receipts || undefined,
        options:promptOptions(pair,actions,publicEvents,gap,packActed),
    });
}

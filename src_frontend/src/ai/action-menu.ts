import { actionKey, allowed, sequenceConsumed } from '../protocol/actions.ts';
import { compareSeq, type Action, type Pair } from '../protocol/messages.ts';
import type { HistoryEntry } from '../storage/recordings.ts';
import type { GameSession } from '../session/game-session.svelte';
import type { BatchStep } from './batch.ts';
import type { GameMemory, WindowState } from './seat-state.ts';
import { toolPolicy } from './tool-policy.ts';
import { actionsFor, toolName } from './action-adapter.ts';
import { decisionBasis, relevantChat } from './turn.ts';

export function isPrivateChat(action: Action) {
    return action.action === 'game_chat' && action.channel !== 'game';
}

export function onlyFinishingActions(menu: Action[]) {
    return menu.length > 0 && menu.every(a => a.action === 'end_speech' || a.action === 'pass');
}

export function sameOptions(offered:Action[], live:Action[]) {
    const keys = new Set(live.map(a => JSON.stringify(a)));
    return offered.length === keys.size && offered.every(a => keys.has(JSON.stringify(a)));
}

// A delayed echo of our own chat must not wake a seat that chose to wait for its peers.
export function waitEvidence(pair: Pair, rows: HistoryEntry[]) {
    return decisionBasis(pair,rows.filter(r => r.event.event !== 'chat' || r.event.sender !== pair.self.user_id));
}

export function hasApplied(pair: Pair, sequence: string) {
    return sequenceConsumed(sequence,pair.self.current_game?.last_sequence);
}

type SeatView = Pick<GameSession,'history'|'queue'>;

export function signupComplete(pair: Pair, session: SeatView, state: WindowState) {
    return state.signupConfirmed || session.queue?.acceptedInWindow(pair,'sheriff_candidacy') ||
        pair.self.current_game!.submitted.some(row => row.action === 'sheriff_candidacy');
}

/** Select live actions before applying the quota for this batch. */
export function actionMenu(pair: Pair, session: SeatView, memory: GameMemory, state: WindowState, batchId?: string): Action[] {
    // The handoff receipt can precede the snapshot which removes every old speaking option.
    if (state.speechEnded) return [];
    const rows = session.history;
    const board = pair.room.current_game!;
    if (board.phase === 'sheriff_signup' && signupComplete(pair,session,state)) return [];
    const received = rows.filter(row => relevantChat(pair,row.event));
    const available = actionsFor(pair);
    const passAwaitingBoard = state.passSequence !== undefined && !hasApplied(pair,state.passSequence);
    const skillPending = (a: Action) => {
        const submitted = state.submittedSkills.get(actionKey(a)) ?? pair.self.current_game!.submitted.find(row =>
            row.action === 'use_skill' && row.skill_instance_id === a.skill_instance_id);
        return !submitted || !allowed(pair,a,submitted);
    };
    const skills = available.filter(a => a.action === 'use_skill');
    const pendingSkill = skills.some(skillPending);
    const playable = available.filter(a => {
        const key = actionKey(a);
        // The server may reopen a remaining night skill after its original target leaves.
        if (state.consumed.has(key) && !(a.action === 'pass' && state.passSequence && !passAwaitingBoard && pendingSkill)) return false;
        if (a.action === 'use_skill' && (passAwaitingBoard || !skillPending(a))) return false;
        if (a.action === 'pass' && skills.length && !pendingSkill) return false;
        return true;
    });
    // A reserved follow-up can be rescheduled when the confirmed action changes the board.
    const onlyChat = playable.every(isPrivateChat);
    return playable.filter(a => {
        if (!isPrivateChat(a) || batchId) return true;
        const peers = received.filter(r => r.event.channel === a.channel && r.event.decision_id === a.decision_id);
        const last = peers.at(-1);
        if (last && (state.seenPrivateSeq === undefined ? last.live : compareSeq(last.event.seq,state.seenPrivateSeq)>0)) return true;
        // A successful line in a mixed batch must not silence a correction on this same channel.
        const tool = toolName(a);
        const failed = (step: BatchStep) => step.tool === tool && step.state === 'failed';
        if (memory.feedback?.window === pair.room.window_id && memory.feedback?.steps?.some(failed) ||
            memory.feedback?.corrections?.some(step => step.window === pair.room.window_id && failed(step))) return true;
        const group = toolPolicy(tool).batchGroup;
        if (onlyChat && !state.followUpReserved && !state.replacement && group && state.toolBatches[group]?.length) return false;
        return !peers.some(r => !r.live) && (a.channel !== 'faction' || board.night_step === 'wolves');
    });
}

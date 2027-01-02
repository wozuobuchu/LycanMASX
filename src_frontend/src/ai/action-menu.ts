import { actionKey, allowed, hasRequiredSeats, sequenceConsumed } from '../protocol/actions.ts';
import type { Action, Pair } from '../protocol/messages.ts';
import type { GameSession } from '../session/game-session.svelte';
import type { BatchStep } from './batch.ts';
import type { GameMemory } from './game-memory.ts';
import type { WindowState } from './seat-state.ts';
import { isNote } from './tool-policy.ts';
import { unreadChat } from './discussion.ts';
import { actionsFor, toolName } from './action-adapter.ts';
import { relevantChat } from './context/basis.ts';

export function isPrivateChat(action: Action) {
    return action.action === 'game_chat' && action.channel !== 'game';
}

/** An empty candidate list is valid for direction choices and skills that do not select seats. */
export function forcedDecline(a:Action) {
    return a.action === 'decision' && a.choices?.includes('reject') && (a.choices.length === 1 || !hasRequiredSeats(a));
}

export function sameOptions(offered:Action[], live:Action[]) {
    const keys = new Set(live.map(a => JSON.stringify(a)));
    return offered.length === keys.size && offered.every(a => keys.has(JSON.stringify(a)));
}

export function hasApplied(pair: Pair, sequence: string) {
    return sequenceConsumed(sequence,pair.self.current_game?.last_sequence);
}

type SeatView = Pick<GameSession,'history'|'queue'>;

export function signupComplete(pair: Pair, session: SeatView, state: WindowState) {
    return state.signupConfirmed || session.queue?.acceptedInWindow(pair,'sheriff_candidacy') ||
        pair.self.current_game!.submitted.some(row => row.action === 'sheriff_candidacy');
}

export function continuesDecision(memory:GameMemory, state:WindowState) {
    const prior = memory.feedback;
    const steps = prior?.window === state.id ? prior.steps : undefined;
    const correction = prior?.corrections?.some(s => s.window === state.id && s.state === 'failed' && !isNote(s.tool));
    // A reservation only relaxes the time budget. After wait it cannot initiate a follow-up.
    return state.replacement || correction ||
        !state.waitingFor && (state.followUpReserved || state.failures > 0 ||
            steps?.some(s => s.state === 'failed' && s.tool !== 'set_speech_direction'));
}

/** Only new requests need to check whether a replayed conversation should reopen. */
export function actionMenu(pair: Pair, session: SeatView, memory: GameMemory, state: WindowState, mode:'offer'|'execute' = 'offer'): Action[] {
    // The handoff receipt can precede the snapshot which removes every old speaking option.
    if (state.speechEnded) return [];
    const board = pair.room.current_game!;
    if (board.phase === 'sheriff_signup' && signupComplete(pair,session,state)) return [];
    const available = actionsFor(pair);
    const passAwaitingBoard = state.passSequence !== undefined && !hasApplied(pair,state.passSequence);
    const skillPending = (a: Action) => {
        const submitted = state.submittedSkills.get(actionKey(a)) ?? pair.self.current_game!.submitted.find(row =>
            row.action === 'use_skill' && row.skill_instance_id === a.skill_instance_id);
        return !submitted || !allowed(pair,a,submitted);
    };
    const skills = available.filter(a => a.action === 'use_skill' && hasRequiredSeats(a));
    const pending = new Set(skills.filter(skillPending));
    const playable = available.filter(a => {
        const key = actionKey(a);
        // The server may reopen a remaining night skill after its original target leaves.
        if (state.consumed.has(key) && !(a.action === 'pass' && state.passSequence && !passAwaitingBoard && pending.size)) return false;
        if (a.action === 'use_skill' && (passAwaitingBoard || !pending.has(a))) return false;
        if (a.action === 'pass' && skills.length && !pending.size) return false;
        return true;
    });
    if (mode === 'execute') return playable;
    return playable.filter(a => {
        if (!isPrivateChat(a) || a.channel === 'faction' && board.night_step === 'wolves') return true;
        const tool = toolName(a);
        const failed = (step: BatchStep) => step.tool === tool && step.state === 'failed';
        const prior = memory.feedback;
        if (prior?.window === state.id && prior.steps?.some(failed) ||
            prior?.corrections?.some(step => step.window === pair.room.window_id && failed(step))) return true;
        // Replayed chat is context. Only a new peer message can reopen a recovered conversation.
        const peers = session.history.filter(({stream,event}) => stream === 'private' && event.channel === a.channel &&
            event.decision_id === a.decision_id && relevantChat(pair,event));
        if (peers.some(row => !row.live)) {
            const previous = memory.discussion;
            if (unreadChat(pair,peers,previous)) return true;
            // A failed request or a lookup may need the original reply tool after its input was marked read.
            return previous?.window === state.id && previous.offered.includes(tool) && continuesDecision(memory,state) &&
                !prior?.steps?.some(step => step.tool === tool && step.state === 'success');
        }
        return a.channel !== 'faction' || peers.length > 0;
    });
}

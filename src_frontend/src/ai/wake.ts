import { actionKey } from '../protocol/actions/rules.ts';
import type { Action, Pair } from '../protocol/messages.ts';
import type { HistoryEntry } from '../protocol/history.ts';
import { toolName } from './action-adapter.ts';
import { continuesDecision, isPrivateChat } from './action-menu.ts';
import { stopsBatch, type BatchStep } from './batch.ts';
import { newDiscussion } from './discussion.ts';
import { listeningDelay, messageDelay } from './listening.ts';
import type { GameMemory } from './game-memory.ts';
import type { WindowState } from './seat-state.ts';
import { toolPolicy } from './tool-policy.ts';

/** A successful wait covers only the unspent opportunities the model actually saw. */
export function waitingFor(menu:Action[], steps:BatchStep[]) {
    if (!steps.some(s => s.tool === 'wait' && s.state === 'success') || steps.some(stopsBatch)) return;
    return pendingActions(menu,steps);
}

export function pendingActions(menu:Action[], steps:BatchStep[]) {
    const done = new Set(steps.filter(s => s.state === 'success').map(s => s.tool));
    return menu.filter(a => {
        if (a.action === 'game_chat' || a.action === 'pass' || (a.action === 'use_skill' && done.has('pass'))) return false;
        const tool = toolName(a);
        return toolPolicy(tool).executor === 'game' && !done.has(tool);
    }).map(actionKey);
}

export function hasNewAction(menu:Action[], waited?:string[]) {
    return menu.some(a => !isPrivateChat(a) && (!waited || a.action !== 'pass' && !waited.includes(actionKey(a))));
}

/** Zero permits a request. Without evidence there is no timer to arm. */
export function wakeDelay(pair:Pair, rows:HistoryEntry[], menu:Action[], memory:GameMemory, state:WindowState, now:number) {
    if (continuesDecision(memory,state)) return 0;
    if (memory.listening) return listeningDelay(memory.listening,now);
    if (hasNewAction(menu,state.waitingFor)) return 0;
    const previous = memory.discussion;
    if (!newDiscussion(pair,rows,previous)) return;
    return messageDelay(previous?.night === pair.room.current_game!.night ? previous.sentAt : undefined,now);
}

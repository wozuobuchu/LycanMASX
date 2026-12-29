import { isId, object, type Pair } from '../protocol/messages.ts';
import type { HistoryEntry } from '../protocol/history.ts';
import { relevantChat } from './context/basis.ts';

/** The evidence cut belongs to the dispatched input, even if chat arrives before the reply. */
export type Discussion = {night:number; window:string; chats:string[]; offered:string[]; votes:string; sentAt:number};

export function restoreDiscussion(value:unknown):Discussion | undefined {
    if (object(value) && typeof value.night === 'number' && isId(value.window) && Array.isArray(value.chats) && value.chats.every(isId) &&
        Array.isArray(value.offered) && value.offered.every(t => typeof t === 'string') &&
        typeof value.votes === 'string' && typeof value.sentAt === 'number' && Number.isFinite(value.sentAt))
        return {night:value.night,window:value.window,chats:value.chats,offered:value.offered,votes:value.votes,sentAt:value.sentAt};
}

function votes(pair:Pair) {
    return JSON.stringify(pair.self.current_game!.wolf_attack_votes ?? []);
}

export function discussionAt(pair:Pair, rows:HistoryEntry[], sentAt:number, previous?:Discussion, offered:string[]=[]):Discussion {
    // A replay can fill a hole below the highest private sequence. Remember just this window's peer messages.
    const chats = new Set(previous?.window === pair.room.window_id ? previous?.chats : []);
    for (const {stream,event} of rows) {
        if (stream === 'private' && relevantChat(pair,event)) chats.add(event.seq);
    }
    return {night:pair.room.current_game!.night,window:pair.room.window_id!,chats:[...chats],offered,votes:votes(pair),sentAt};
}

export function newDiscussion(pair:Pair, rows:HistoryEntry[], previous?:Discussion) {
    const seen = previous?.window === pair.room.window_id ? previous : undefined;
    return !!seen && seen.votes !== votes(pair) || unreadChat(pair,rows,previous);
}

export function unreadChat(pair:Pair, rows:HistoryEntry[], previous?:Discussion) {
    const seen = previous?.window === pair.room.window_id ? previous : undefined;
    // Pack chat spans night steps. A collaboration belongs to one invitation window.
    const sameNight = previous?.night === pair.room.current_game!.night;
    const chats = new Set(seen?.chats);
    return rows.some(({stream,event,live}) => stream === 'private' &&
        (live || seen || event.channel === 'faction' && sameNight) &&
        !chats.has(event.seq) && relevantChat(pair,event));
}

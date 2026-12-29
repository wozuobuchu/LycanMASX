import type { Action, Pair } from '../../protocol/messages.ts';

export type ChatChannel = {
    key:string;
    channel:'game'|'spectator'|'faction'|'collaboration';
    decision?:string;
    action?:Action;
};
export type Drafts = Record<string,{text:string; intentId?:string}>;

/** Read access keeps a channel visible even when there is no matching write action. */
export function chatChannels({room,self}: Pair) {
    const actions = self.actions.filter(a => a.action === 'game_chat' || a.action === 'spectator_chat');
    const tabs:ChatChannel[] = [];
    function add(key:string, channel:ChatChannel['channel'], invitation?:Action) {
        const offer = invitation ?? actions.find(a => (a.channel ?? 'spectator') === channel && a.decision_id === undefined);
        const action = self.chat[channel] === 'write' ? offer : undefined;
        tabs.push({key,channel,decision:invitation?.decision_id,action});
    }
    add('main',room.running ? 'game' : 'spectator');
    if (room.running && self.chat.faction) add('faction','faction');
    if (self.chat.collaboration) {
        for (const a of actions) {
            if (a.channel === 'collaboration' && a.decision_id !== undefined)
                add('invite/'+a.decision_id,'collaboration',a);
        }
    }
    if (room.running && self.chat.spectator) add('spectator','spectator');
    return tabs;
}

export function canSend(tab:ChatChannel, online:boolean, expired:boolean, spectatorChatPending = false) {
    return online && !!tab.action && !(tab.action.action === 'game_chat' ? expired : spectatorChatPending);
}

export function pruneDrafts(drafts:Drafts, channels:ChatChannel[]) {
    for (const key of Object.keys(drafts)) {
        if (!channels.some(tab => tab.key === key)) delete drafts[key];
    }
}

/** Retyping even the same text creates a new draft without the old submission ID. */
export function acceptDraft(drafts:Drafts, intentId:string) {
    for (const [key,draft] of Object.entries(drafts)) {
        if (draft.intentId === intentId) delete drafts[key];
    }
}

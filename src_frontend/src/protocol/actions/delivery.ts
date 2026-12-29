import type { GameClient } from '../client.ts';
import type { HistoryEntry } from '../history.ts';
import { compareSeq, GameError, isId, type Fields, type Hand, type Pair } from '../messages.ts';
import { matchesChat, sameWindow, signupEvidence } from './evidence.ts';
import type { Receipts } from './receipt.ts';
import { allowed, chatText, isLastSequence, sequenceConsumed } from './rules.ts';
import type { Intent, LateUpdate, Update } from './types.ts';

type Preparation =
    | {kind:'wait_sequence'}
    | {kind:'signup'; pair:Pair; state:'accepted'|'signup_closed'}
    | {kind:'failed'; code:string}
    | {kind:'ready'; pair:Pair; hand:Hand|null};

const transient = new Set(['busy','timeout','invalid_frame','invalid_reply']);
const interrupted = new Set(['disconnected','cancelled','replaced']);
const refresh = new Set(['stale_window','deadline_passed','wrong_phase','invalid_target','skill_unavailable','ambiguous_skill','not_allowed']);

export const isTransient = (code:string) => transient.has(code);
// A negative reply belongs to one request. Only a transport failure can suspend the whole queue.
export const isInterrupted = (error:unknown) =>
    error instanceof GameError && error.detail.ok !== false && interrupted.has(error.code);

/** Local timeouts and malformed replies leave delivery unresolved. A server timeout is a rejection. */
export function deliveryError(error:unknown, managed:boolean, spectator:boolean) {
    const code = error instanceof GameError ? error.code : managed ? 'invalid_reply' : 'invalid_command';
    if (isInterrupted(error)) return {kind:'interrupted' as const,code};
    if (code === 'timeout' || code === 'duplicate_action' || code === 'busy' && !spectator || managed && isTransient(code)) {
        const missing = code === 'timeout' ? !(error instanceof GameError && error.detail.ok === false)
            : code === 'invalid_reply' || code === 'invalid_frame';
        return {kind:'probe' as const,code,missing};
    }
    return {kind:'rejected' as const,code,refresh:refresh.has(code)};
}

export type Probe = Extract<ReturnType<typeof deliveryError>,{kind:'probe'}>;

/** Per-seat chat watermarks and one wire request at a time. The queue assigns and persists the sequence. */
export class ActionDelivery {
    private readonly client:GameClient;
    private readonly receipts:Receipts;
    private readonly update:Update;
    private readonly chats = new Map<string,Intent>();

    constructor(client:GameClient, receipts:Receipts, update:Update) {
        this.client = client;
        this.receipts = receipts;
        this.update = update;
    }

    retire(intent:Intent) {
        if (intent.action.action === 'game_chat' && intent.water !== undefined && intent.sequence && intent.result !== 'failed')
            this.chats.set(JSON.stringify([intent.key,intent.args.text]),intent);
    }

    private markChat(intent:Intent, pair:Pair, rows:HistoryEntry[]) {
        const stream = intent.action.channel === 'game' ? 'public' : 'private';
        const paired = stream === 'public' ? pair.room.public_seq : pair.self.private_seq;
        const delivered = rows.filter(row => row.stream === stream).at(-1)?.event.seq;
        intent.water = delivered && compareSeq(delivered,paired)>0 ? delivered : paired;
        const last = pair.self.current_game?.last_sequence;
        for (const [key,prior] of this.chats) {
            if (!sameWindow(prior,pair) || sequenceConsumed(prior.sequence,last)) this.chats.delete(key);
        }
        const prior = this.chats.get(JSON.stringify([intent.key,intent.args.text]));
        if (prior && !matchesChat(prior,pair,rows)) {
            // Both sends can share a watermark. Require one distinct echo per identical message.
            intent.water = prior.water;
            intent.echoCount = (prior.echoCount ?? 1) + 1;
        }
    }

    /** Recheck the live board even when a preceding probe authorized the replay. */
    prepare(intent:Intent, hosted:boolean, history:() => HistoryEntry[]):Preparation {
        const {feed,connection} = this.client;
        const pair = feed?.pair;
        const action = intent.action;
        const spectator = action.action === 'spectator_chat';
        if (!pair || !sameWindow(intent,pair) || (spectator && feed.spectatorChatPending))
            return {kind:'failed',code:hosted && pair ? 'stale_window' : 'wrong_phase'};
        const hand = pair.self.current_game;
        if (!spectator && !isLastSequence(hand?.last_sequence)) return {kind:'wait_sequence'};
        const signup = hosted && signupEvidence(intent,pair);
        if (signup) return {kind:'signup',pair,state:signup};
        if (!allowed(pair,action,intent.args)) return {kind:'failed',code:'wrong_phase'};
        if (!spectator && feed.deadline != null && performance.now() >= feed.deadline)
            return {kind:'failed',code:'deadline_passed'};
        if (spectator || action.action === 'game_chat') {
            if (!chatText(intent.args.text,connection?.limits.codepoints,connection?.limits.chatBytes))
                return {kind:'failed',code:'invalid_chat'};
            if (!spectator && intent.water === undefined) this.markChat(intent,pair,history());
        }
        if (!spectator && (!hand || !isId(intent.game) || !isId(intent.window))) return {kind:'failed',code:'wrong_game'};
        return {kind:'ready',pair,hand:spectator ? null : hand};
    }

    /** Return the original wire promise so a retired command can still retain its own acknowledgement. */
    send(intent:Intent, game:string, current:() => boolean, late:(reply:LateUpdate) => void) {
        const action = intent.action;
        const data:Fields = {...intent.args,action:action.action};
        if (action.action === 'use_skill') data.skill_instance_id = action.skill_instance_id;
        if (action.decision_id !== undefined) data.decision_id = action.decision_id;
        if (action.action !== 'spectator_chat')
            Object.assign(data,{game_id:intent.game,window_id:intent.window,sequence:intent.sequence});
        return this.client.request('game_request',{data},(active,id) => {
            if (!current()) return;
            if (active && id && intent.sequence !== undefined) this.receipts.track(intent,id,this.client,game,late);
            this.update(intent.key,active ? 'sending' : 'checking');
        });
    }
}

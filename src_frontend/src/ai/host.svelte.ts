import { uiError } from '../i18n/ui.ts';
import { SvelteMap, SvelteSet } from 'svelte/reactivity';
import type { Profile } from './profiles.ts';
import { HostedSeat } from './seat.svelte.ts';
import type { GameSession } from '../session/game-session.svelte';
import type { Pair } from '../protocol/messages';

// The tool drawer can close while its independent seats continue receiving game events.
export const hosted = new SvelteMap<string,HostedSeat>();
export const temporary = new SvelteMap<string,Profile>();
export const checked = new SvelteSet<string>();
export const reports = new SvelteMap<string,Error | 'left'>();
export const dispatch = $state({running:false});
export function releaseSeat(id: string) { hosted.get(id)?.close(); hosted.delete(id); }

export function isReady(pair: Pair) {
    return pair.room.members.some(member => member.user_id === pair.self.user_id && member.ready);
}

export async function roomCommand(bot: HostedSeat, action: string, args = {}) {
    const s = bot.session;
    if (!s.online || !s.pair?.self.actions.some(a => a.action === action)) throw uiError('actionUnavailableCheckTheTable');
    if (!await s.command(action,args)) throw s.issue ?? uiError('roomActionUnconfirmed');
}

async function joinRoom(profile: Profile, endpoint: string, room: string, current: () => boolean) {
    let bot = hosted.get(profile.id);
    if (bot?.session.bound != null && bot.session.online) {
        if (bot.session.endpoint !== endpoint || bot.session.bound !== room) throw uiError('leaveTheOtherRoomFirst');
        return;
    }
    bot ??= new HostedSeat(profile,issue => {
        reports.set(profile.id,issue ?? 'left');
        releaseSeat(profile.id);
    });
    hosted.set(profile.id,bot);
    try { await bot.join(endpoint,room,current); }
    catch (error) {
        // An interrupted join still belongs to this login until the server confirms the room or lobby.
        if (bot.session.management.joining && bot.session.retryScheduled) return;
        if (bot.session.bound === null && !bot.session.pendingRoom && !bot.session.connecting && !bot.session.management.joining)
            releaseSeat(profile.id);
        throw error;
    }
}

async function prepareSeat(bot: HostedSeat, current: () => boolean) {
    const s = bot.session, client = s.client, feed = client?.feed;
    if (!client || !feed || !s.online) throw uiError('seatDisconnected');
    function board() {
        if (!current() || !s.online || s.client !== client || client?.feed !== feed || !s.pair || s.pair.room.running)
            throw uiError('roomOrConnectionChanged');
        return s.pair;
    }
    await bot.manage(async () => {
        // Refresh before allocating each seat, including a retry after an uncertain receipt.
        await client.refreshPair();
        let pair = board();
        let target = pair.self.seat;
        if (target === null) {
            const empty = pair.self.actions.find(a => a.action === 'sit')?.seats;
            if (!empty?.length) throw uiError('noEmptySeats');
            target = Math.min(...empty);
            await roomCommand(bot,'sit',{seat:target});
            if (board().self.seat !== target) await client.refreshPair();
            pair = board();
            if (pair.self.seat !== target) throw uiError('checkSeatingAtTheTable');
        }
        if (isReady(pair)) return;
        await roomCommand(bot,'ready');
        if (!isReady(board())) await client.refreshPair();
        pair = board();
        if (pair.self.seat !== target || !isReady(pair)) throw uiError('checkReadyStatusAtThe');
    });
}

export async function dispatchSeats(host: GameSession, profiles: Profile[], action: 'join'|'prepare') {
    const room = host.bound, endpoint = host.endpoint, feed = host.client?.feed;
    if (dispatch.running || room === null || !feed) return;
    const atTable = () => host.online && host.client?.feed === feed && host.bound === room;
    dispatch.running = true;
    try {
        for (const profile of profiles) {
            const id = profile.id;
            try {
                if (!atTable()) throw uiError('leftOriginalRoomDispatchStopped');
                const bot = hosted.get(id);
                if (bot?.managing) throw uiError('seatBusy');
                if (action === 'join') await joinRoom(profile,endpoint,room,atTable);
                else {
                    if (!bot || bot.session.bound !== room || bot.session.endpoint !== endpoint) throw uiError('bringThisAIIntoThe');
                    await prepareSeat(bot,atTable);
                }
                reports.delete(id);
            } catch (error) { reports.set(id,error instanceof Error ? error : uiError('roomOperationFailed')); }
        }
    } finally { dispatch.running = false; }
}

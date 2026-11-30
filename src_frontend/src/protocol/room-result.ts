import { isId, object, type Fields, type Pair, type RequestIdentity } from './messages.ts';

export type RoomWrite = {op:string; fields:Fields; room:string|null; game:string|null; target?:string; request?:RequestIdentity};
function sameFields(a:unknown,b:unknown):boolean {
    if (a === b) return true;
    return object(a) && object(b) && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k=>sameFields(a[k],b[k]));
}
/** Interpret observable state after authentication or a new paired snapshot. */
export function roomResult(w:RoomWrite, room:string|null, pair:Pair|null): 'accepted'|'unknown'|'waiting' {
    if (w.op === 'create_room') return room !== null && w.room === null ? 'accepted' : 'unknown';
    if (w.op === 'join_room') return room !== null && room === w.target ? 'accepted' : 'unknown';
    if (w.op === 'leave_room') return room === null ? 'accepted' : 'unknown';
    if (w.op === 'close_room') return 'unknown'; // Disconnection alone cannot prove the room was closed for everyone.
    if (room === null || room !== w.room) return 'unknown';
    if (!pair) return 'waiting';
    if (w.op === 'kick_member' || w.op === 'force_kick') return pair.room.members.some(m=>m.user_id===w.fields.target_id) ? 'unknown' : 'accepted';
    if (w.op === 'force_abort') {
        const ended = pair.room.last_result;
        return ended?.game_id === w.game && ended?.outcome?.reason === 'administrator_abort' ? 'accepted' : 'unknown';
    }
    const d = w.fields.data;
    if (!object(d)) return 'unknown';
    const me = pair.room.members.find(m=>m.user_id === pair.self.user_id);
    let applied = false;
    switch (d.action) {
        case 'sit': applied = pair.self.seat === d.seat; break;
        case 'spectate': applied = pair.self.seat === null; break;
        case 'ready': case 'unready': applied = me?.ready === (d.action === 'ready'); break;
        case 'start': {
            const hand = pair.self.current_game ?? pair.self.last_result;
            applied = pair.room.game_id !== null && pair.room.game_id !== w.game &&
                (d.locked_role === undefined || hand?.dealt_role === d.locked_role);
            break;
        }
        case 'set_template': {
            // Equal settings alone cannot show that this request reset the room's card locks.
            applied = isId(w.request?.connection_id) && isId(w.request?.request_id) &&
                sameFields(pair.self.last_template_request,w.request) &&
                sameFields(pair.room.configuration.deck,d.deck) && sameFields(pair.room.configuration.rules,d.rules);
            break;
        }
    }
    return applied ? 'accepted' : 'unknown';
}

import { GameError, isId, object, type Fields, type Pair, type Private, type Room } from './messages.ts';

const kinds = new Set(['room_snapshot', 'private_snapshot', 'event_batch', 'sync_batch']);
const groupFields = ['room_id', 'game_id', 'version', 'stream', 'water', 'private_stream_id', 'public_seq', 'private_seq'];

/** One feed belongs to one authenticated membership on one connection. */
export class RoomFeed {
    readonly roomId: string;
    readonly userId: string;
    pair: Pair | null = null;
    deadline: number | null = null;
    private half: Room | null = null;
    private pages?: { header: Fields; fragments: string[] };

    constructor(roomId: string, userId: string) {
        this.roomId = roomId;
        this.userId = userId;
    }

    private damaged(): never {
        this.pages = undefined;
        this.half = null;
        throw new GameError('incomplete_feed');
    }

    unpack(message: Fields): Fields | null {
        if (message.room_id !== this.roomId) return null;
        if (message.event !== 'page') {
            if (this.pages && kinds.has(String(message.event))) {
                if (isId(message.version) && BigInt(message.version) > BigInt(String(this.pages.header.version))) this.pages = undefined;
                else this.damaged();
            }
            return message;
        }
        if (!kinds.has(String(message.kind)) || !isId(message.version) || !(message.game_id === null || isId(message.game_id))
            || !Number.isSafeInteger(message.index) || typeof message.fragment !== 'string' || typeof message.last !== 'boolean') this.damaged();
        if (message.index === 0) {
            if (this.pages && BigInt(message.version) < BigInt(String(this.pages.header.version))) return null;
            this.pages = {header: message, fragments: []};
        }
        const group = this.pages;
        if (!group || message.index !== group.fragments.length || message.kind !== group.header.kind
            || groupFields.some(key => group.header[key] !== message[key])) this.damaged();
        // The server budgets queued frames, not the total size of a paginated private history.
        group.fragments.push(message.fragment);
        if (!message.last) return null;
        this.pages = undefined;
        let result: unknown;
        try { result = JSON.parse(group.fragments.join('')); } catch { this.damaged(); }
        if (!object(result) || result.event !== message.kind || groupFields.some(key => key in message && result[key] !== message[key])) this.damaged();
        return result;
    }

    snapshot(message: Fields): Pair | null {
        if (!isId(message.version) || !(message.game_id === null || isId(message.game_id)) || !isId(message.public_seq)
            || !(message.remaining_ms === null || (typeof message.remaining_ms === 'number' && message.remaining_ms >= 0))) this.damaged();
        if (this.pair && BigInt(message.version) <= BigInt(this.pair.room.version)) return null;
        if (message.event === 'room_snapshot') {
            if (!Array.isArray(message.members) || !object(message.configuration)) this.damaged();
            this.half = message as Room;
            return null;
        }
        if (message.user_id !== this.userId || !isId(message.private_stream_id) || !isId(message.private_seq)
            || !Array.isArray(message.actions) || !object(message.chat)) this.damaged();
        const room = this.half;
        if (!room || room.game_id !== message.game_id || room.version !== message.version || room.window_id !== message.window_id
            || room.public_seq !== message.public_seq) this.damaged();
        this.half = null;
        this.pair = { room, self: message as Private };
        this.deadline = room.remaining_ms === null ? null : performance.now() + room.remaining_ms;
        return this.pair;
    }

    calibrate(message: Fields) {
        const pair = this.pair;
        if (pair && message.game_id === pair.room.game_id && message.window_id === pair.room.window_id
            && message.private_stream_id === pair.self.private_stream_id && isId(message.version)
            && BigInt(message.version) >= BigInt(pair.room.version) && typeof message.remaining_ms === 'number' && message.remaining_ms >= 0) {
            this.deadline = performance.now() + message.remaining_ms;
        }
    }
}

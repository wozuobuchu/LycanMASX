/** Decimal strings are the wire and storage representation, including zero. */
export type Id = string;
export type RequestIdentity = {connection_id: Id; request_id: Id};
export const UINT64_MAX = (1n << 64n) - 1n;
/** Serial-number ordering within one retained event stream, including uint64 rollover. */
export function compareSeq(a:Id,b:Id) {
    const distance = (BigInt(a) - BigInt(b)) & UINT64_MAX;
    return distance === 0n ? 0 : distance < (1n << 63n) ? 1 : -1;
}
export function isId(value: unknown): value is Id {
    return typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value) && BigInt(value) <= UINT64_MAX;
}
export const bytes = (text: string) => new TextEncoder().encode(text).length;
export const localId = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), n => n.toString(16).padStart(2, '0')).join('');
export type Fields = Record<string, unknown>;
// Older servers disclosed the donor seat for these three merchant gifts.
export function identifiesMerchantDonor(row: unknown): boolean {
    return object(row) && (row.skill === 'inspect_alignment' || row.skill === 'poison' || row.skill === 'protect')
        && object(row.source) && row.source.origin === 'granted' && 'seat' in row.source;
}
export type Registration = { display_name: string; admin?: boolean; bot?: boolean; avatar?: number };
export function isBotId(id: unknown) {
    return isId(id) && (BigInt(id) & (1n << 57n)) !== 0n;
}
export function isAdminId(id: unknown) {
    return isId(id) && (BigInt(id) & (1n << 58n)) !== 0n;
}
export type Credentials = { user_id: Id; token: string; recordingKey: string; display_name?: string };
export type Cursor = { game_id: Id; public_seq: Id; private_stream_id: Id; private_seq: Id };
type Envelope = { room_id: Id; game_id: Id | null; version: Id; window_id?: Id; remaining_ms: number | null; public_seq: Id };
export type GameEvent = Fields & { event: string; seq: Id };
export type Batch = Envelope & { event: 'event_batch' | 'sync_batch'; game_id: Id; stream: 'public' | 'private';
    private_stream_id?: Id; water: Id; events: GameEvent[]; truncated: boolean };
export type Member = { user_id: Id; name: string; avatar?: number; seat: number | null; ready: boolean; online: boolean };
export type TemplateCatalog = { roles: string[]; presets: string[] };

/** Keep server order. Older servers wrapped each key in an object with a display label. */
export function readTemplateCatalog(value: unknown): TemplateCatalog | undefined {
    function keys(entries: unknown) {
        if (!Array.isArray(entries) || !entries.length) return;
        const result = entries.map((item: unknown) => object(item) ? item.key : item);
        if (!result.every((key): key is string => typeof key === 'string' && key.length > 0)) return;
        if (new Set(result).size === result.length) return result;
    }
    if (!object(value)) return;
    const roles = keys(value.roles), presets = keys(value.presets);
    if (roles && presets) return {roles, presets};
}

export type Configuration = { deck: Record<string, number>; rules: Record<string, boolean | string> };
export type Action = { action: string; skill?: string; skill_instance_id?: Id; decision_id?: Id; seats?: number[];
    direction?: 'clockwise' | 'counterclockwise';
    candidates?: (number | null)[]; min_targets?: number; max_targets?: number; helpers?: number[]; helper_count?: number;
    selected_skills?: string[]; choices?: string[]; standing?: boolean[]; channel?: string; target?: number; source?: Fields };
export type Participant = { user_id: Id; display_name: string; avatar?: number; seat: number; alive: boolean; role?: string };
export type Board = { game_id: Id; window_id: Id; phase: string; day: number; night: number; night_step?: string;
    participants: Participant[]; speaker: number | null; sheriff: number | null; badge_discarded: boolean; bear_roared?: boolean | null;
    candidates: number[]; speech: {order: number[]; index: number; current: number; next: number | null} | null;
    vote: {kind: string; round: number; candidates: number[]} | null; configuration: Configuration;
    outcome?: {reason: string; winning_players?: Id[]; winning_factions?: number[]; cards?: {seat: number; user_id: Id; role: string}[]} };
export type Hand = Fields & { role: string; seat: number; last_sequence: Id | null; submitted: Fields[]; knowledge: Fields[] };
export type Room = Envelope & { event: 'room_snapshot'; members: Member[]; host_id: Id; player_count: number;
    running: boolean; preset_key: string | null; configuration: Configuration; current_game: Board | null; last_result: Board | null;
    start_requirements?: { satisfied: boolean; empty_seats: number[]; offline_seats: number[]; unready_seats: number[] } };
export type Private = Envelope & { event: 'private_snapshot'; user_id: Id; private_seq: Id; private_stream_id: Id;
    last_template_request?: RequestIdentity;
    seat: number | null; actions: Action[]; room_operations: {op: string; target_ids?: Id[]}[];
    chat: Record<string, 'read' | 'write'>; current_game: Hand | null; last_result: Hand | null };
export type Pair = {room: Room; self: Private};
export type Reply = Fields & {ok: boolean; request_id: Id; op?: string; error?: string};

export class GameError extends Error {
    readonly code: string;
    readonly detail: Fields;
    constructor(code: string, detail: Fields = {}) {
        super(code);
        this.code = code;
        this.detail = detail;
    }
}

export function object(value: unknown): value is Fields {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

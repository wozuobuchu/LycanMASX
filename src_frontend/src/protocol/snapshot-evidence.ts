import { object, type Pair } from './messages.ts';

export function snapshotEvidence({room,self}: Pair) {
    const board = room.current_game;
    if (!board) return undefined;
    const election = board.phase.startsWith('sheriff_') || board.vote?.kind === 'sheriff';
    const votes = self.current_game?.wolf_attack_votes;
    return {window:board.window_id, phase:board.phase, night:board.night, version:room.version, bearRoared:board.bear_roared,
        candidates:election ? board.candidates : undefined,
        wolfVotes:Array.isArray(votes) ? votes.filter(object).map(({seat,target})=>({seat,target})) : undefined};
}
export type EvidenceFrame = NonNullable<ReturnType<typeof snapshotEvidence>>;

/** Keep changes, including a boundary when a campaign ends. Each list belongs to one private stream. */
export function appendEvidence(frames: EvidenceFrame[], frame: EvidenceFrame | undefined) {
    if (!frame) return;
    const last = frames.at(-1);
    if (!last || last.window !== frame.window || last.bearRoared !== frame.bearRoared ||
        JSON.stringify(last.candidates) !== JSON.stringify(frame.candidates) ||
        JSON.stringify(last.wolfVotes) !== JSON.stringify(frame.wolfVotes)) frames.push(frame);
}

export function campaignEvidence(frames: EvidenceFrame[]) {
    const changes = [];
    let previous: number[] | undefined;
    let signupWindow: string | null = null;
    let previousNight: number | undefined;
    for (const {window,version,phase,night,candidates} of frames) {
        if (!candidates || previousNight !== night) {
            previous = undefined;
            signupWindow = null;
        }
        previousNight = night;
        if (!candidates) continue;
        if (phase === 'sheriff_signup' && signupWindow !== window) {
            signupWindow = window;
            previous = undefined;
        }
        const prior = previous;
        const added = prior && candidates.filter(n => !prior.includes(n));
        const removed = prior?.filter(n => !candidates.includes(n));
        if (!prior || added?.length || removed?.length)
            changes.push({signupWindow, window, version, candidates, added, removed});
        previous = candidates;
    }
    return changes;
}

/** Project only this stream's snapshots through the version visible at the start of the lookup. */
export function mergeEvidence(frames: Pair[], memory: EvidenceFrame[], version: string, window?: string) {
    const upper = BigInt(version);
    const versions = new Map<string,EvidenceFrame>();
    for (const frame of [...frames.map(snapshotEvidence),...memory]) {
        if (frame && (!window || frame.window === window) && BigInt(frame.version) <= upper)
            versions.set(frame.version,frame);
    }
    const changes: EvidenceFrame[] = [];
    for (const frame of [...versions.values()].sort((a,b)=>BigInt(a.version)<BigInt(b.version)?-1:1))
        appendEvidence(changes,frame);
    return window ? changes.filter(frame =>
        typeof frame.bearRoared === 'boolean' || frame.wolfVotes || frame.candidates) : changes;
}

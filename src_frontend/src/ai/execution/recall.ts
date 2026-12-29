import { compareSeq } from '../../protocol/messages.ts';
import { campaignEvidence, type EvidenceFrame } from '../../protocol/snapshot-evidence.ts';
import { evidenceLimit, historyAtDecision } from '../../protocol/history.ts';
import type { GameSession } from '../../session/game-session.svelte';
import type { PendingBatch, StepResult } from '../batch.ts';
import { hasChatFilter, recallPage, recallQuery, searchFields } from '../context/recall.ts';
import type { ToolCall } from '../providers.ts';
import type { GameMemory } from '../game-memory.ts';
import type { WindowState } from '../seat-state.ts';
import type { ArchiveWait } from './local.ts';

type RecallContext = {
    session:Pick<GameSession,'pair'|'history'|'client'|'historyPending'|'awaitingPermissionsOnly'|'deadline'|'gap'|'recoveryError'>;
    memory:Pick<GameMemory,'text'|'language'>;
    state:Pick<WindowState,'id'|'recalled'|'followUpReserved'>;
    evidenceFrames:readonly EvidenceFrame[];
    active:() => boolean;
    currentTurn:() => boolean;
    checkpoint:(progress:PendingBatch) => void;
    withArchiveTime:ArchiveWait;
};

/** Freeze the evidence at step start, including both stream limits and the paired snapshot version. */
export async function recall(call:ToolCall, batch:PendingBatch, context:RecallContext):Promise<StepResult> {
    const {session:s,memory:{language,text},state,active,currentTurn,checkpoint,evidenceFrames,withArchiveTime} = context;
    const request = searchFields(call.args);
    const last = state.recalled;
    // An explicit page command inherits every filter. A repeated search can see newly delivered evidence.
    const paging = recallQuery(request.query,language).earlier;
    if (!batch.recall && paging && !last?.next) return {state:'failed',detail:text('noEarlierRecords')};
    if (!active() || batch.window !== state.id) return {state:'expired',detail:text('recallWindowClosed')};
    const source = s.pair!;
    batch.recall ??= {...(paging && last ? searchFields(last) : request),cursor:paging ? last?.next : undefined,
        page:paging ? (last?.page ?? 1)+1 : 1,
        ...evidenceLimit(source,s.history),version:source.room.version};
    // The frozen query is safe to repeat until the runner checkpoints the completed page.
    checkpoint(batch);
    const cut = batch.recall, search = searchFields(cut);
    const {window:id,election} = recallQuery(search.query,language);
    const visible = s.history.filter(row => compareSeq(row.event.seq,cut[row.stream])<=0);
    const reader = s.client!;
    const frames = (id || election) && !hasChatFilter(search) ? evidenceFrames.filter(frame =>
        (!id || frame.window === id) && BigInt(frame.version) <= BigInt(cut.version)) : undefined;
    // The evidence is frozen. A same-window permission refresh only fences the next tool.
    const readable = () => active() || currentTurn() && s.awaitingPermissionsOnly;
    const [look, archived] = await withArchiveTime(() => Promise.all([
        frames ? reader.recordings?.evidence(source,frames,id,cut.version) : undefined,
        reader.history(source).catch(() => undefined),
    ]),readable) ?? [];
    if (!readable()) {
        const syncing = s.historyPending && !reader.windowChanging && s.pair?.room.window_id === batch.window &&
            performance.now() < (s.deadline ?? 0);
        return syncing ? {state:'failed',detail:text('syncingRecordsRecallAfterSync')} : {state:'expired',detail:text('recallWindowClosed')};
    }
    const known = look?.frames ?? frames;
    const snapshots = election && known ? campaignEvidence(known) : known;
    const gap = s.gap || !!s.recoveryError || !reader.recordings || !!look?.gap || !archived;
    const rows = archived ? historyAtDecision(source,visible,archived,cut) : visible;
    const board = source.room.current_game!;
    const page = recallPage(rows,search,cut.cursor,snapshots,board.participants,language,board);
    state.recalled = {...search,...page,gap,page:cut.page ?? 1};
    state.followUpReserved = true;
    return {state:'success',detail:gap ? text('visibleHistoryRetrievedWithGaps') : text('personalHistoryRetrieved'),value:state.recalled};
}

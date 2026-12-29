import type { Pair } from '../../protocol/messages.ts';
import type { GameSession } from '../../session/game-session.svelte';
import type { Recordings } from '../../storage/recordings.ts';
import { toolName } from '../action-adapter.ts';
import { actionMenu } from '../action-menu.ts';
import type { BatchStep, PendingBatch, StepResult } from '../batch.ts';
import { newDiscussion } from '../discussion.ts';
import type { ToolCall } from '../providers.ts';
import type { GameMemory } from '../game-memory.ts';
import type { WindowState } from '../seat-state.ts';
import { isNote } from '../tool-policy.ts';
import { hasNewAction, pendingActions } from '../wake.ts';

export type ArchiveWait = <T>(work:() => Promise<T>, active:() => boolean) => Promise<T | undefined>;

type LocalContext = {
    session:Pick<GameSession,'pair'|'history'|'queue'>;
    memory:GameMemory;
    state:WindowState;
    active:() => boolean;
    withArchiveTime:ArchiveWait;
};

/** Share the notebook's per-call jobs across offline prewrites, foreground execution and detached receipts. */
export function beginLocalTools(batch:PendingBatch, archive:Recordings | null | undefined, pair:Pair, context:LocalContext) {
    const {session,memory,state,active,withArchiveTime} = context;
    const notes = memory.notebook.begin(batch,archive,pair.room.game_id!,pair.self.private_stream_id);
    function prewrite(remaining:ToolCall[]) {
        for (const call of remaining) {
            if (!call.invalid && isNote(call.tool) && batch.offered.some(a => toolName(a) === call.tool))
                void notes.write(call);
        }
    }

    async function execute(tool:'direction'|'wait'|'note', call:ToolCall, progress:PendingBatch):Promise<StepResult> {
        if (tool === 'wait') return {state:'success',detail:memory.text('waitingForEvents')};
        if (tool === 'direction') {
            if (!active() || !memory.speech.offer(session.pair!)) return {state:'expired',detail:memory.text('actionWindowClosed')};
            return memory.speech.set(call.args.direction)
                ? {state:'success',detail:memory.text('directionSaved')}
                : {state:'failed',detail:memory.text('invalidToolArguments')};
        }
        // Start the write even when there is no time to wait for its receipt.
        const work = notes.write(call);
        const waiting = progress.remaining.some(item => item.tool === 'wait') && pendingActions(batch.offered,progress.completed);
        return await withArchiveTime(() => work, () => {
            if (batch.window !== state.id || !active()) return false;
            if (!waiting || memory.listening) return true;
            const live = session.pair!;
            return !newDiscussion(live,session.history,memory.discussion) &&
                !hasNewAction(actionMenu(live,session,memory,state),waiting);
        }) ?? {state:'note_pending',detail:memory.text('savingNotes')};
    }

    function detach(steps:BatchStep[]) {
        if (!steps.some(step => step.state === 'note_pending')) return;
        const pending = {batch:{...batch,completed:steps,remaining:[]},work:notes.finish(steps)};
        memory.notebook.pending.push(pending.batch);
        return pending;
    }
    return {prewrite,execute,detach};
}

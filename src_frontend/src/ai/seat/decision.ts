import { actionsFor } from '../action-adapter.ts';
import { sameOptions } from '../action-menu.ts';
import { canDispatch } from '../budget.ts';
import { requestModel, type RequestOptions } from '../decision/request.ts';
import { saveCheckpoint, saveFeedback } from '../decision-recovery.ts';
import type { DecisionRunner } from '../decision-runner.ts';
import { acceptReply } from '../execution/handoff.ts';
import { toolPolicy } from '../tool-policy.ts';

export type FailedRequest = Extract<Awaited<ReturnType<typeof requestDecision>>,{error:unknown}>;

/** Only an uninterrupted change of options can replace the entire decision. */
export async function requestDecision(runner:DecisionRunner, options:RequestOptions) {
    const reply = await requestModel(runner,options,received => acceptReply(runner,received));
    if (!reply?.batch) return reply;
    const {session,window:state,memory} = runner;
    const {entry,batch} = reply;
    if (session.historyPending && session.online && session.pair) await runner.waitForReplay();
    // A disconnected batch must recheck each choice even when the restored hand arrived first.
    if (batch.transportIssue || !runner.currentTurn() || sameOptions(runner.offered,actionsFor(session.pair!)) ||
        !canDispatch(state.budget(),runner.deadline()-performance.now()))
        return {entry,batch,replaced:false};
    state.replacement = true;
    state.followUpReserved = false;
    const keep = batch.remaining.some(call => toolPolicy(call.tool).allowAfterWindow);
    if (!keep) {
        state.pendingBatch = undefined;
        // A discarded reply has no receipts. Keep the old ones readable without calling them the latest batch.
        if (memory.feedback?.window === state.id && memory.feedback.steps?.length) {
            memory.feedback = {...memory.feedback,superseded:true};
            saveFeedback(memory);
        }
    }
    saveCheckpoint(memory,state);
    return {entry,batch:keep ? batch : undefined,replaced:true};
}

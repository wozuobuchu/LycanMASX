import { actionKey } from '../../protocol/actions.ts';
import { localId, type Action, type Fields } from '../../protocol/messages.ts';
import { toolName } from '../action-adapter.ts';
import { startBatch } from '../batch.ts';
import type { DecisionReply } from '../decision/request.ts';
import type { DecisionRunner } from '../decision-runner.ts';

/** A rehost and the original writer must update the same recording, even if both finish. */
export function acceptReply(runner:Pick<DecisionRunner,'acceptBatch'>, reply:DecisionReply) {
    const {window,menu,calls,batchId,version,receivedAt} = reply;
    const batch = startBatch(window,calls.map(call => ({...call,batchId})),menu,{version});
    batch.decisionKey = [receivedAt,batchId];
    runner.acceptBatch(batch);
    return batch;
}

export function automaticBatch(window:string, action:Action, args:Fields, reason:string, label:string) {
    const call = {batchId:localId(),id:actionKey(action),index:0,tool:toolName(action),args};
    const batch = startBatch(window,[call],[action]);
    batch.automatic = {reason,label};
    return batch;
}

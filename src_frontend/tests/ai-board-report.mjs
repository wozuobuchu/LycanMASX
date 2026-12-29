import { setTimeout as delay } from 'node:timers/promises';
import { opportunityKey } from './hosted-room.mjs';

// Every seat plays. Even a quiet window can have a Worker starting or a command in flight.
// The observer can see victory before the other sockets receive their final snapshots and receipts.
export async function awaitBoard(host,trace,count) {
    const outcome=await host.locator('[data-outcome]').getAttribute('data-outcome',{timeout:180000});
    const deadline=performance.now()+5000;
    while ((trace.settled.size<count || trace.pending.size) && performance.now()<deadline) await delay(20);
    return outcome;
}

// Store only the identifiers and timing needed for diagnosis, never chat or model input.
function describeWrite({game_id,seat,window_id,phase,action,decision_id,skill_instance_id,requestId,sequence,sentAt,receivedAt,error}) {
    return {game_id,seat,window_id,phase,action,decision_id,skill_instance_id,requestId,sequence,sentAt,receivedAt,error};
}

export function boardReport(trace,count,metrics) {
    const submitted=new Set(trace.accepted.map(opportunityKey));
    const unmatched=[], unsettled=[];
    const rejections=trace.rejected.map(describeWrite), pending=Array.from(trace.pending,describeWrite);
    for(let seat=0;seat<count;seat++){
        if (!trace.settled.has(seat)) unsettled.push(seat);
        const m=metrics[seat]??={tasks:0,automatic:0,accepted:0,expired:0,invalid:0,invalidCalls:0,timedOut:0};
        const offers=[...trace.offered].filter(([,task])=>task.seat===seat);
        const missed=offers.filter(([key])=>!submitted.has(key));
        unmatched.push(...missed.map(([,task])=>task));
        m.offeredTurns=offers.length;
        m.onTimeTurns=offers.length-missed.length;
        m.onTimeRate=m.offeredTurns ? m.onTimeTurns/m.offeredTurns : null;
        m.invalidPerRequest=m.tasks ? m.invalid/m.tasks : null;
        const rejected=rejections.filter(a=>a.seat===seat);
        m.serverRejections=rejected.length;
        m.duplicateSubmissions=rejected.filter(a=>a.error==='duplicate_action').length;
    }
    const duplicates=rejections.filter(a=>a.error==='duplicate_action').length;
    return {count,metrics,duplicates,unmatched,rejections,pending,unsettled};
}

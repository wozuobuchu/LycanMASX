import { GameError, type Reply, type RequestIdentity } from '../messages.ts';
import type { GameClient } from '../client.ts';
import type { Intent, LateReceipt, CommandReceipt } from './types.ts';

function rejection(code?: string): CommandReceipt | undefined {
    if (!code || ['timeout','duplicate_action'].includes(code)) return;
    return {state:'failed',code};
}

async function combineReceipts(earlier: LateReceipt, latest: LateReceipt): LateReceipt {
    const first = await Promise.race([earlier,latest]);
    if (first?.state === 'accepted') return first;
    const [a,b] = await Promise.all([earlier,latest]);
    if (a?.state === 'accepted') return a;
    if (b?.state === 'accepted') return b;
    // Only explicit rejections from every send prove that the command failed.
    return a && b;
}

/** A retry and the original attempt can both receive replies, in either order. */
export class Receipts {
    private readonly receipts = new WeakMap<Intent,LateReceipt>();
    private readonly missingReplies = new WeakMap<Intent,Set<number>>();

    track(intent:Intent, id:RequestIdentity, client:GameClient, game:string, settle:(reply:CommandReceipt)=>void) {
        const attempt = intent.attempts;
        const previous = this.receipts.get(intent);
        const receipt = client.connection?.retiredReceipt(id,game,async reply => {
            const code = reply.error ?? 'invalid_reply';
            if (reply.ok || rejection(code)) this.missingReplies.get(intent)?.delete(attempt);
            // A rejection applies only if no other send of the same intent may still succeed.
            if (!reply.ok && (!rejection(reply.error) || previous && (await previous)?.state !== 'failed')) return;
            if (!reply.ok && intent.attempts !== attempt) return;
            settle(reply.ok ? {state:'accepted'} : {state:'failed',code});
        });
        if (!receipt) return;
        const latest: LateReceipt = receipt.then(reply => reply?.ok ? {state:'accepted'} : rejection(reply?.error));
        this.receipts.set(intent,previous ? combineReceipts(previous,latest) : latest);
    }

    timeout(intent:Intent) {
        if (!this.receipts.has(intent)) return;
        const missing = this.missingReplies.get(intent) ?? new Set<number>();
        missing.add(intent.attempts);
        this.missingReplies.set(intent,missing);
    }

    missing(intent:Intent) { return !!this.missingReplies.get(intent)?.size; }
    get(intent:Intent) { return this.receipts.get(intent); }
    restore(intent:Intent, reply:CommandReceipt) { this.receipts.set(intent,Promise.resolve(reply)); }

    retain(intent:Intent, wire?:Promise<Reply>) {
        const late = this.get(intent) ?? wire?.then(():CommandReceipt => ({state:'accepted'}),
            error => error instanceof GameError && error.detail.ok === false ? rejection(error.code) : undefined);
        if (late) this.receipts.set(intent,late);
        return late;
    }
}

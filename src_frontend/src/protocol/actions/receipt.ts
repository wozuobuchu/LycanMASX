import { GameError, type Reply, type RequestIdentity } from '../messages.ts';
import type { GameClient } from '../client.ts';
import type { Intent, LateReceipt, LateUpdate, CommandReceipt } from './types.ts';

function rejection(intent:Intent, code?:string): CommandReceipt | undefined {
    // This path only handles actual server replies. A local timer has no reply to classify.
    if (!code || code === 'duplicate_action' || (code === 'timeout' && !intent.step)) return;
    // A malformed acknowledgement cannot resolve a tracked step, even after a local timeout.
    if (intent.step && (code === 'invalid_reply' || code === 'invalid_frame')) return;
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

    track(intent:Intent, id:RequestIdentity, client:GameClient, game:string, notify:(reply:LateUpdate)=>void) {
        const attempt = intent.attempts;
        const previous = this.receipts.get(intent);
        const receipt = client.connection?.retiredReceipt(id,game,async reply => {
            // A duplicate rules out further retries but cannot settle the original write.
            if (!reply.ok && reply.error === 'duplicate_action' && intent.step) {
                this.missingReplies.get(intent)?.delete(attempt);
                notify(reply.error);
                return;
            }
            const result = reply.ok ? {state:'accepted' as const} : rejection(intent,reply.error);
            if (!result) return;
            this.missingReplies.get(intent)?.delete(attempt);
            // A rejection applies only if no other send of the same intent may still succeed.
            if (!reply.ok && previous && (await previous)?.state !== 'failed') return;
            if (!reply.ok && intent.attempts !== attempt) return;
            notify(result);
        });
        if (!receipt) return;
        const latest: LateReceipt = receipt.then(reply => reply?.ok ? {state:'accepted'} : rejection(intent,reply?.error));
        this.receipts.set(intent,previous ? combineReceipts(previous,latest) : latest);
    }

    markUnresolved(intent:Intent) {
        if (!this.receipts.has(intent)) return;
        const missing = this.missingReplies.get(intent) ?? new Set<number>();
        missing.add(intent.attempts);
        this.missingReplies.set(intent,missing);
    }

    missing(intent:Intent) { return !!this.missingReplies.get(intent)?.size; }
    get(intent:Intent) {
        const raw = this.receipts.get(intent);
        // Retryable rejections count when combining attempts. Only the queue can check the
        // sequence and deadline before reporting a failed command to the UI or the agent.
        if (!intent.step) return raw;
        return raw?.then(reply => reply?.state === 'failed' && (reply.code === 'timeout' || reply.code === 'busy')
            ? undefined : reply);
    }
    restore(intent:Intent, reply:CommandReceipt) { this.receipts.set(intent,Promise.resolve(reply)); }

    retain(intent:Intent, wire?:Promise<Reply>) {
        const late = this.receipts.get(intent) ?? wire?.then(():CommandReceipt => ({state:'accepted'}),
            error => error instanceof GameError && error.detail.ok === false ? rejection(intent,error.code) : undefined);
        if (late) this.receipts.set(intent,late);
        return this.get(intent);
    }
}

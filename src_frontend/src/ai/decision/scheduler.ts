import { translator } from '../../i18n/index.ts';
import type { DecisionRequest, DecisionResult } from '../providers.ts';
import { canDispatch, SUBMISSION_MS, type RequestBudget } from '../budget.ts';

type QueuedDecision = Omit<DecisionRequest,'observation'|'timeoutMs'>;
type Job = { key: string; deadline: () => number; refreshDeadline: () => void; start: () => void };
const MAX_CONCURRENT_PER_KEY = 64;
const pending: Job[] = [];
const active = new Set<Job>();
const limitedUntil = new Map<string,number>();

/** Apply updated game clocks to both queued requests and Workers already holding a slot. */
export function refreshMoveDeadlines() {
    for (const job of [...active,...pending]) job.refreshDeadline();
}
function drain() {
    refreshMoveDeadlines();
    pending.sort((a,b) => a.deadline() - b.deadline());
    for (const job of [...pending]) {
        if ((limitedUntil.get(job.key) ?? 0) > performance.now()) continue;
        let inFlight = 0;
        for (const running of active) if (running.key === job.key) inFlight++;
        if (inFlight >= MAX_CONCURRENT_PER_KEY) continue;
        pending.splice(pending.indexOf(job),1);
        active.add(job);
        job.start();
    }
}

/** Discard stale observations. onStart may return a refund if its permit expires before fetch. */
export function requestMove(config: QueuedDecision, deadline: () => number, signal: AbortSignal,
    observe: (remainingMs: number) => string | null, onStart: () => boolean | void | (() => void),
    budget:RequestBudget = {count:0,failures:0,purpose:'first'}, onDispatched?: (sentAt:number) => void): Promise<DecisionResult | null> {
    const t = translator(config.language);
    return new Promise(resolve => {
        let worker: Worker | undefined;
        let done = false;
        let authorized = false;
        let dispatched = false;
        let checkingDispatch = false;
        let grantedDeadline: number | undefined;
        let refund: (() => void) | undefined;
        const cutoff = () => deadline() - SUBMISSION_MS;
        const remaining = () => Math.floor(cutoff() - performance.now());
        const abort = () => finish({ok:false, detail:t('cancelled')});
        const expire = () => finish({ok:false,reason:'timeout',detail:worker ? t('requestTimedOut') : t('queueTimeout')});
        let timer: ReturnType<typeof setTimeout> | undefined;
        let scheduledUntil: number | undefined;
        const key = config.provider + '/' + config.apiKey;
        const job: Job = {key,deadline,refreshDeadline() {
            const end = cutoff(), now = performance.now();
            let until = end;
            if (checkingDispatch || end <= now) {
                if (!authorized && worker) { finish(null); return; }
                if (!authorized || dispatched) { expire(); return; }
                // An unacknowledged grant might already have started fetch. Ask the Worker
                // for proof before refunding it, but never accept a result after cutoff.
                if (!checkingDispatch) {
                    checkingDispatch = true;
                    worker?.postMessage({checkDispatch:true});
                    if (done) return;
                }
                until = deadline();
            } else if (authorized && !dispatched && grantedDeadline !== end) {
                grantedDeadline = end;
                worker?.postMessage({calibration:true,deadline:performance.timeOrigin+end});
            }
            const delay = until - now;
            if (delay <= 0) { expire(); return; }
            if (until === scheduledUntil) return;
            clearTimeout(timer);
            scheduledUntil = until;
            timer = setTimeout(() => { scheduledUntil = undefined; job.refreshDeadline(); },Math.ceil(delay));
        },start() {
            job.refreshDeadline();
            if (done) return;
            const timeoutMs = remaining();
            if (timeoutMs < 1) { expire(); return; }
            try {
                const observation = observe(timeoutMs);
                if (observation === null) { finish(null); return; }
                job.refreshDeadline();
                if (done) return;
                if (remaining() < 1) { expire(); return; }
                worker = new Worker(new URL('../probe.worker.ts', import.meta.url), {type:'module'});
                worker.onmessage = ({data}:MessageEvent<DecisionResult | {ready:true} | {dispatched:true;sentAt:number} | {dispatchExpired:true}>) => {
                    if (done) return;
                    if ('dispatchExpired' in data) {
                        // Only the Worker knows whether a grant awaiting acknowledgement reached fetch.
                        refund?.(); refund = undefined;
                        finish(null); return;
                    }
                    if ('dispatched' in data) {
                        dispatched = true; refund = undefined;
                        onDispatched?.(data.sentAt);
                        job.refreshDeadline();
                        return;
                    }
                    if ('ready' in data) {
                        if (authorized) return;
                        if (remaining() <= 0 || signal.aborted) { finish(null); return; }
                        const started = onStart();
                        if (started === false) { finish(null); return; }
                        if (typeof started === 'function') refund = started;
                        const end = cutoff();
                        if (end <= performance.now() || signal.aborted) { refund?.(); finish(null); return; }
                        authorized = true;
                        grantedDeadline = end;
                        job.refreshDeadline();
                        if (done) { refund?.(); return; }
                        try {
                            worker!.postMessage({dispatch:true,deadline:performance.timeOrigin+end});
                        } catch {
                            refund?.();
                            finish({ok:false,detail:t('workerDispatchFailed')});
                        }
                        return;
                    }
                    // A late 429 still applies to other requests sharing this credential.
                    if (!data.ok && data.status === 429) {
                        const until = performance.now() + Math.min(data.retryAfterMs ?? 1000, 86_400_000);
                        if (until > (limitedUntil.get(key) ?? 0)) {
                            limitedUntil.set(key,until);
                            setTimeout(() => {
                                if (limitedUntil.get(key) !== until) return;
                                limitedUntil.delete(key);
                                drain();
                            }, Math.ceil(until-performance.now()));
                        }
                    }
                    receive(data);
                };
                worker.onerror = () => receive({ok:false,detail:t('workerLoadFailed')});
                worker.postMessage({...config,observation,timeoutMs,scheduled:true});
            } catch { finish({ok:false,detail:t('workerStartupFailed')}); }
        }};
        function receive(result: DecisionResult) {
            // Worker errors and replies can both beat a delayed cutoff timer.
            if (checkingDispatch || performance.now() >= cutoff()) {
                if (authorized) expire();
                else finish(null);
                return;
            }
            finish(result);
        }
        function finish(result: DecisionResult | null) {
            if (done) return;
            done = true;
            clearTimeout(timer); signal.removeEventListener('abort',abort); worker?.terminate();
            const index = pending.indexOf(job);
            if (index >= 0) pending.splice(index,1);
            active.delete(job);
            resolve(result);
            queueMicrotask(drain);
        }
        if (signal.aborted) { abort(); return; }
        if (!canDispatch(budget,deadline()-performance.now())) { finish(null); return; }
        signal.addEventListener('abort',abort,{once:true});
        pending.push(job);
        drain();
    });
}

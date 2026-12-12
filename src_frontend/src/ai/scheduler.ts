import { MAX_MODEL_REQUEST_MS, type DecisionRequest, type DecisionResult } from './providers.ts';
import { canDispatch, dispatchMargin, exhausted, type RequestBudget } from './budget.ts';

type QueuedDecision = Omit<DecisionRequest,'observation'|'timeoutMs'>;
type Observation = string | {input:string; toolMarginMs:number};
type Job = { config: QueuedDecision; deadline: () => number; refreshDeadline: () => void; start: () => void };
const pending: Job[] = [];
const active = new Set<Job>();
const limitedUntil = new Map<string,number>();
function credential(job: Job) { return job.config.provider + '/' + job.config.apiKey; }
/** Apply updated game clocks to both queued requests and Workers already holding a slot. */
export function refreshMoveDeadlines() {
    for (const job of [...active,...pending]) job.refreshDeadline();
}
function drain() {
    refreshMoveDeadlines();
    pending.sort((a,b) => a.deadline() - b.deadline());
    for (const job of [...pending]) {
        if ((limitedUntil.get(credential(job)) ?? 0) > performance.now()) continue;
        const sameProvider = [...active].filter(j => j.config.provider === job.config.provider);
        if (sameProvider.length >= 6 || sameProvider.filter(j => credential(j) === credential(job)).length >= 3) continue;
        pending.splice(pending.indexOf(job),1);
        active.add(job);
        job.start();
    }
}

/** Discard stale observations. onStart may return a refund if its permit expires before fetch. */
export function requestMove(config: QueuedDecision, deadline: () => number, signal: AbortSignal,
    observe: (remainingMs: number) => Observation | null, onStart: () => boolean | void | (() => void),
    budget:RequestBudget = {count:0,failures:0,purpose:'first'}, onDispatched?: () => void): Promise<DecisionResult | null> {
    return new Promise(resolve => {
        let worker: Worker | undefined;
        let done = false;
        let authorized = false;
        let dispatched = false;
        let grantedDeadline: number | undefined;
        let checkedDeadline: number | undefined;
        let refund: (() => void) | undefined;
        let permit = budget;
        let startedAt: number | undefined;
        const cutoff = () => Math.min(deadline(), (startedAt ?? Infinity) + MAX_MODEL_REQUEST_MS);
        const remaining = () => Math.floor(cutoff() - performance.now());
        const abort = () => finish({ok:false, detail:'已取消'});
        const expire = () => finish({ok:false,reason:'timeout',detail:worker ? '请求超时' : '排队超时'});
        let timer: ReturnType<typeof setTimeout> | undefined;
        let scheduledUntil: number | undefined;
        const job: Job = {config,deadline,refreshDeadline() {
            const end = deadline(), margin = dispatchMargin(permit);
            if (!authorized && margin && !canDispatch(permit,end-performance.now())) { finish(null); return; }
            if (authorized && !dispatched && grantedDeadline !== end) {
                grantedDeadline = end;
                worker?.postMessage({calibration:true,deadline:performance.timeOrigin+end});
            }
            if (authorized && !dispatched && margin && performance.now() >= end-margin && checkedDeadline !== end) {
                checkedDeadline = end;
                worker?.postMessage({checkDispatch:true,budget:permit,deadline:performance.timeOrigin+end});
                if (done) return;
            }
            const awaitingDispatch = !dispatched && checkedDeadline !== end;
            const until = awaitingDispatch ? Math.min(cutoff(),end-margin) : cutoff();
            const delay = until - performance.now();
            if (delay <= 0) { expire(); return; }
            if (until === scheduledUntil) return;
            clearTimeout(timer);
            scheduledUntil = until;
            timer = setTimeout(() => { scheduledUntil = undefined; job.refreshDeadline(); },Math.ceil(delay));
        },start() {
            const key = credential(job);
            // Queue time belongs to the game window. Only a dispatched Worker uses its inference budget.
            startedAt = performance.now();
            job.refreshDeadline();
            if (done) return;
            // Ordinary decisions still see their full action window in the observation.
            const timeoutMs = remaining();
            if (timeoutMs < 1) { expire(); return; }
            try {
                const prepared = observe(Math.floor(deadline() - startedAt));
                if (prepared === null) { finish(null); return; }
                if (typeof prepared !== 'string') permit = {...budget,toolMarginMs:prepared.toolMarginMs};
                const observation = typeof prepared === 'string' ? prepared : prepared.input;
                job.refreshDeadline();
                if (done) return;
                if (remaining() < 1) { expire(); return; }
                worker = new Worker(new URL('./probe.worker.ts', import.meta.url), {type:'module'});
                worker.onmessage = ({data}:MessageEvent<DecisionResult | {ready:true} | {dispatched:true} | {dispatchExpired:true}>) => {
                    if (done) return;
                    if ('dispatchExpired' in data) {
                        // Only the Worker knows whether a grant awaiting acknowledgement reached fetch.
                        refund?.(); refund = undefined;
                        finish(null); return;
                    }
                    if ('dispatched' in data) {
                        dispatched = true; refund = undefined;
                        onDispatched?.();
                        job.refreshDeadline();
                        return;
                    }
                    if ('ready' in data) {
                        if (authorized) return;
                        const end = deadline();
                        if (remaining() <= 0 || !canDispatch(permit,end-performance.now()) || signal.aborted) { finish(null); return; }
                        const started = onStart();
                        if (started === false) { finish(null); return; }
                        if (typeof started === 'function') refund = started;
                        authorized = true;
                        grantedDeadline = end;
                        job.refreshDeadline();
                        if (done) { refund?.(); return; }
                        try {
                            worker!.postMessage({dispatch:true,budget:permit,deadline:performance.timeOrigin+end,
                                dispatchBy:performance.timeOrigin+end-dispatchMargin(permit)});
                        } catch {
                            refund?.();
                            finish({ok:false,detail:'模型模块派发失败'});
                        }
                        return;
                    }
                    // A late Worker message can arrive before the deadline timer.
                    const now = performance.now();
                    if (data.ok && now >= cutoff()) { expire(); return; }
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
                    finish(data);
                };
                worker.onerror = () => finish({ok:false,detail:'模型模块加载失败'});
                worker.postMessage({...config,observation,timeoutMs,scheduled:true});
            } catch { finish({ok:false,detail:'模型模块启动失败'}); }
        }};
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
        if (exhausted(budget)) { finish(null); return; }
        signal.addEventListener('abort',abort,{once:true});
        pending.push(job);
        drain();
    });
}

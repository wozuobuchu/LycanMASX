import { MAX_MODEL_REQUEST_MS, MIN_SPEECH_RECOVERY_MS, type DecisionRequest, type DecisionResult } from './providers.ts';

type QueuedDecision = Omit<DecisionRequest,'observation'|'timeoutMs'>;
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

/** A null observation discards stale queued work before opening a Worker. */
export function requestMove(config: QueuedDecision, deadline: () => number, signal: AbortSignal,
    observe: (remainingMs: number) => string | null, onStart: () => void): Promise<DecisionResult | null> {
    return new Promise(resolve => {
        let worker: Worker | undefined;
        let done = false;
        let startedAt: number | undefined;
        let reserveForRecovery = false;
        const cutoff = () => {
            const end = deadline();
            if (startedAt === undefined) return end;
            const available = end - startedAt;
            const budget = reserveForRecovery ? available / 2 : available;
            return startedAt + Math.min(budget, MAX_MODEL_REQUEST_MS);
        };
        const remaining = () => Math.floor(cutoff() - performance.now());
        const abort = () => finish({ok:false, detail:'已取消'});
        const expire = () => finish({ok:false,reason:'timeout',detail:'请求超时'});
        let timer: ReturnType<typeof setTimeout> | undefined;
        let scheduledUntil: number | undefined;
        const job: Job = {config,deadline,refreshDeadline() {
            const until = cutoff();
            const delay = until - performance.now();
            if (delay <= 0) { expire(); return; }
            if (until === scheduledUntil) return;
            clearTimeout(timer);
            scheduledUntil = until;
            timer = setTimeout(expire,Math.ceil(delay));
        },start() {
            const key = credential(job);
            // Queue time belongs to the game window. Only a dispatched Worker uses its inference budget.
            startedAt = performance.now();
            reserveForRecovery = config.speechMode === 'primary' && deadline() - startedAt >= 2 * MIN_SPEECH_RECOVERY_MS;
            job.refreshDeadline();
            // Ordinary decisions still see their full action window in the observation.
            const timeoutMs = config.speechMode ? remaining() : Math.floor(deadline() - startedAt);
            if (timeoutMs < 1) { expire(); return; }
            try {
                const observation = observe(timeoutMs);
                if (observation === null) { finish(null); return; }
                if (remaining() < 1) { expire(); return; }
                worker = new Worker(new URL('./probe.worker.ts', import.meta.url), {type:'module'});
                worker.onmessage = ({data}:MessageEvent<DecisionResult>) => {
                    if (done) return;
                    // An overdue draft cannot consume the recovery budget. Keep explicit provider failures intact.
                    const now = performance.now();
                    if (data.ok && now >= cutoff() && now < deadline()) { expire(); return; }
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
                worker.postMessage({...config,observation,timeoutMs});
                onStart();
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
        signal.addEventListener('abort',abort,{once:true});
        pending.push(job);
        drain();
    });
}

export const MAX_WINDOW_REQUESTS = 10;
export const MAX_CONSECUTIVE_FAILURES = 3;
export const RETRY_CUTOFF_MS = 8000;
// Reserve time to dispatch a follow-up and carry out its answer.
export const WAIT_ACTION_RESERVE_MS = 2 * RETRY_CUTOFF_MS;
// Public speech only. Adjust the interval here and rebuild the frontend.
export const LISTEN_COOLDOWN_MS = 20_000;
export const LISTEN_CUTOFF_MS = 8_000;

export type Purpose = 'first'|'reserved'|'followup'|'correction'|'replacement';
export type RequestBudget = {count:number; failures:number; purpose:Purpose; listening?:boolean};

export function requestPurpose(count:number, failures:number, reserved:boolean, replacement:boolean): Purpose {
    // Refreshing the menu before the first fetch still uses the first request's deadline.
    if (count === 0) return failures > 0 ? 'correction' : 'first';
    if (replacement) return 'replacement';
    // An interrupted note preserves both the action slot and any earlier failure streak.
    if (reserved) return 'reserved';
    return failures > 0 ? 'correction' : 'followup';
}

export function exhausted({count,failures}:Pick<RequestBudget,'count'|'failures'>) {
    if (failures >= MAX_CONSECUTIVE_FAILURES) return '连续失败 '+failures+' 轮';
    if (count >= MAX_WINDOW_REQUESTS) return '已用完本窗 '+MAX_WINDOW_REQUESTS+' 次调用';
    return '';
}

export function dispatchMargin({purpose,listening}:RequestBudget) {
    if (listening) return LISTEN_CUTOFF_MS;
    return purpose === 'first' || purpose === 'reserved' ? 0 : RETRY_CUTOFF_MS;
}

/** The budget describes the seat immediately before this request is charged. */
export function canDispatch(budget:RequestBudget, remainingMs:number) {
    const margin = dispatchMargin(budget);
    return !exhausted(budget) && (budget.listening ? remainingMs >= margin : remainingMs > margin);
}

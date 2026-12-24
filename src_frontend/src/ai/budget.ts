export const MAX_WINDOW_REQUESTS = 10;
const MAX_CONSECUTIVE_FAILURES = 3;
export const RETRY_CUTOFF_MS = 10_000;
// Public listening and both private discussion channels use the same per-seat interval.
export const LISTEN_COOLDOWN_MS = 20_000;

type Purpose = 'first'|'reserved'|'followup'|'correction'|'replacement';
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
    if (failures >= MAX_CONSECUTIVE_FAILURES) return 'failures' as const;
    if (count >= MAX_WINDOW_REQUESTS) return 'requests' as const;
    return undefined;
}

export function dispatchMargin({purpose,listening}:RequestBudget) {
    if (listening) return RETRY_CUTOFF_MS;
    return purpose === 'first' || purpose === 'reserved' ? 0 : RETRY_CUTOFF_MS;
}

/** The budget describes the seat immediately before this request is charged. */
export function canDispatch(budget:RequestBudget, remainingMs:number) {
    const margin = dispatchMargin(budget);
    return !exhausted(budget) && (budget.listening ? remainingMs >= margin : remainingMs > margin);
}

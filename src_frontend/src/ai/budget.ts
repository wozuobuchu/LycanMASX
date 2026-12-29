export const MAX_WINDOW_REQUESTS = 10;
const MAX_CONSECUTIVE_FAILURES = 3;
// Only inference stops early. Commands use the actual game deadline.
export const SUBMISSION_MS = 10_000;
// Bound local I/O so a slow archive still leaves time to ask the model.
export const ARCHIVE_RESERVE_MS = SUBMISSION_MS + 10_000;
// Public listening and both private discussion channels use the same per-seat interval.
export const LISTEN_COOLDOWN_MS = 20_000;

type Purpose = 'first'|'reserved'|'followup'|'correction'|'replacement';
export type RequestBudget = {count:number; failures:number; purpose:Purpose};

export function requestPurpose(count:number, failures:number, reserved:boolean, replacement:boolean): Purpose {
    // Keep the request purpose for recordings, independent of dispatch timing.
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

/** The budget describes the seat immediately before this request is charged. */
export function canDispatch(budget:RequestBudget, remainingMs:number) {
    return !exhausted(budget) && remainingMs >= SUBMISSION_MS + 1;
}

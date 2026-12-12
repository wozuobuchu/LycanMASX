export const MAX_WINDOW_REQUESTS = 10;
export const MAX_CONSECUTIVE_FAILURES = 3;
export const RETRY_CUTOFF_MS = 8000;

export type Purpose = 'first'|'reserved'|'followup'|'correction'|'replacement';
export type RequestBudget = {count:number; failures:number; purpose:Purpose; toolMarginMs?:number};

export function hasBatchLimit(tool: string) {
    return tool !== 'wait' && tool !== 'end_speak' && tool !== 'pass';
}

export function toolGroup(tool: string) {
    if (tool === 'append_note' || tool === 'update_note') return 'notes';
    if (tool.startsWith('use_skill_')) return 'use_skill';
    if (tool.startsWith('reply_')) return 'reply';
    if (tool.startsWith('collaboration_chat_')) return 'collaboration_chat';
    return tool;
}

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

export function dispatchMargin({purpose,toolMarginMs = 0}:RequestBudget) {
    const requestMargin = purpose === 'first' || purpose === 'reserved' ? 0 : RETRY_CUTOFF_MS;
    return Math.max(requestMargin,toolMarginMs);
}

/** The budget describes the seat immediately before this request is charged. */
export function canDispatch(budget:RequestBudget, remainingMs:number) {
    return !exhausted(budget) && remainingMs > dispatchMargin(budget);
}

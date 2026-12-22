export const TOOL_BATCH_LIMIT = 2;
export type BatchIds = string[];

export function canUseBatch(ids: BatchIds = [], batchId?: string) {
    return ids.length < TOOL_BATCH_LIMIT || (batchId !== undefined && ids.includes(batchId));
}

export function chargeBatch(ids: BatchIds, batchId: string) {
    if (!canUseBatch(ids,batchId)) return false;
    if (!ids.includes(batchId)) ids.push(batchId);
    return true;
}

export function refundBatch(ids: BatchIds | undefined, batchId: string) {
    const index = ids?.indexOf(batchId) ?? -1;
    if (ids && index >= 0) ids.splice(index,1);
}

export function restoreBatchIds(value: unknown): BatchIds {
    if (Array.isArray(value) && value.length <= TOOL_BATCH_LIMIT && value.every(id => typeof id === 'string'))
        return value;
    return [];
}

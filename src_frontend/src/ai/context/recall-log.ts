import { isId, object, type Fields } from '../../protocol/messages.ts';
import type { BatchStep } from '../batch.ts';
import type { Recall } from '../seat-state.ts';
import { periodPattern, recallChannels, searchFields, type RecallSearch } from './recall.ts';

type Lookup = RecallSearch & {
    batchId:string; index:number; state:BatchStep['state']; page?:number;
    count?:number; hasEarlier?:boolean; gap?:boolean; unknownPeriod?:boolean;
    hits?:{entries:number[]; snapshots:number[]};
    repeated?:true;
};
type Evidence = {entries:Recall['entries']; snapshots:NonNullable<Recall['snapshots']>};
export type RecallLog = {calls:Lookup[]; evidence?:Evidence; incomplete?:boolean};

function validFilters(row:Fields) {
    return typeof row.query === 'string' &&
        (row.period === undefined || typeof row.period === 'string' && periodPattern.test(row.period)) &&
        (row.channel === undefined || recallChannels.some(name => name === row.channel)) &&
        (row.speaker === undefined || Number.isSafeInteger(row.speaker) && Number(row.speaker) >= 0) &&
        (row.page === undefined || Number.isSafeInteger(row.page) && Number(row.page) > 0);
}

export function validEntries(entries:unknown):entries is Recall['entries'] {
    return Array.isArray(entries) && entries.every(row => object(row) &&
        (row.source === 'public' || row.source === 'private') && object(row.event) && isId(row.event.seq));
}

function validSnapshots(value:unknown):value is Evidence['snapshots'] {
    return Array.isArray(value) && value.every(frame => object(frame) && isId(frame.window) && isId(frame.version));
}

export function isRecall(value: unknown): value is Recall {
    return object(value) && validFilters(value) && typeof value.gap === 'boolean' && validEntries(value.entries) &&
        (value.snapshots === undefined || Array.isArray(value.snapshots) && value.snapshots.every(object)) &&
        (value.next === undefined || object(value.next) && Object.values(value.next).every(seq => seq === null || isId(seq)));
}

// Keep exact, seat-visible values. A backfill can change the date of the same event,
// and two kinds of snapshot can share a version. Both changes matter for repeat detection.
function remember<T>(pool:T[], rows:T[]) {
    const positions = new Map(pool.map((row,i) => [JSON.stringify(row),i]));
    return rows.map(row => {
        const key = JSON.stringify(row);
        const index = positions.get(key);
        if (index !== undefined) return index;
        positions.set(key,pool.length);
        return pool.push(row)-1;
    });
}

/** Each completed step contributes once, even when the batch is resumed. */
export function recordRecalls(log:RecallLog, steps:BatchStep[]) {
    for (const {batchId,index,tool,args,state,value} of steps) {
        if (tool !== 'recall' || !batchId || log.calls.some(row => row.batchId === batchId && row.index === index)) continue;
        const result = state === 'success' && isRecall(value) ? value : undefined;
        const call:Lookup = {batchId,index,state,...searchFields(result ?? args),
            page:result && (result.page ?? 1), count:result && result.entries.length + (result.snapshots?.length ?? 0),
            hasEarlier:result && !!result.next, gap:result?.gap || undefined, unknownPeriod:result?.unknownPeriod};
        if (result) {
            const pool = log.evidence ??= {entries:[],snapshots:[]};
            call.hits = {entries:remember(pool.entries,result.entries),snapshots:remember(pool.snapshots,result.snapshots ?? [])};
            const previous = [...log.calls].reverse().find(row => row.hits && row.page === call.page && row.query === call.query &&
                row.period === call.period && row.speaker === call.speaker && row.channel === call.channel);
            if (previous && previous.gap === call.gap && previous.unknownPeriod === call.unknownPeriod &&
                previous.hasEarlier === call.hasEarlier && JSON.stringify(previous.hits) === JSON.stringify(call.hits))
                call.repeated = true;
        }
        log.calls.push(call);
    }
}

/** Drop optional archive data before sacrificing a pending command or the request budget. */
export function compactRecallLog(log:RecallLog):RecallLog {
    return {calls:log.calls.map(({hits,repeated,...row}) => row),incomplete:true};
}

export function restoreRecallLog(value:unknown, attempts:number):RecallLog {
    if (!object(value) || !Array.isArray(value.calls)) return {calls:[],incomplete:attempts > 0 || undefined};
    const calls = value.calls.filter((row):row is Lookup => object(row) && typeof row.batchId === 'string' &&
        Number.isSafeInteger(row.index) && typeof row.state === 'string' && validFilters(row) &&
        (row.count === undefined || Number.isSafeInteger(row.count) && Number(row.count) >= 0));
    const log:RecallLog = {calls,incomplete:value.incomplete === true || calls.length !== value.calls.length || undefined};
    const pool = value.evidence;
    if (object(pool) && validEntries(pool.entries) && validSnapshots(pool.snapshots)) {
        const {entries,snapshots} = pool;
        const valid = (indices:unknown,size:number) => Array.isArray(indices) &&
            indices.every(i => Number.isSafeInteger(i) && i >= 0 && i < size);
        if (calls.every(row => !row.hits || valid(row.hits.entries,entries.length) &&
            valid(row.hits.snapshots,snapshots.length))) return {...log,evidence:{entries,snapshots}};
    }
    if (pool !== undefined || calls.some(row => row.state === 'success')) return compactRecallLog(log);
    return log;
}

export function promptLog(log?:RecallLog) {
    return {calls:log?.calls.map(row=>({...searchFields(row),state:row.state,page:row.page,count:row.count,
        hasEarlier:row.hasEarlier,gap:row.gap,unknownPeriod:row.unknownPeriod,repeated:row.repeated})) ?? [],incomplete:log?.incomplete};
}

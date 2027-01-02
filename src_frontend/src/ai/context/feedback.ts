import { isId, object, type Fields } from '../../protocol/messages.ts';
import { transportSummaries } from '../decision-feedback.ts';
import type { Memory, promptHistory } from './history.ts';
import { visibleEvent } from './visibility.ts';
import { isRecall, promptLog, type RecallLog } from './recall-log.ts';
import { searchFields, type recallPage, type RecallSearch } from './recall.ts';

type Page = ReturnType<typeof recallPage> & Partial<RecallSearch> & {page?:number; omittedCount?:number};
type Evidence = {
    history:ReturnType<typeof promptHistory>['history'];
    feedback:unknown;
    recall:string;
    page?:Page;
    recalledSnapshots?:Page['snapshots'];
    recallLog?:RecallLog;
    recentEvents?:Memory[];
    window:string;
};

/** A model request is self-contained. Only the projected copies can carry references. */
class PromptRecords {
    needsGuide = false;
    private events = new Map<string,Fields>();
    private snapshots = new Map<string,Fields>();
    private nextSnapshot = 1;
    private labeled = new Set<string>();
    private phases = new Map<string,string>();

    event(source:string, event:Fields) {
        if (event.truncated || 'observed_window' in event || event.period === null) this.needsGuide = true;
        const seq = event.seq;
        if (!isId(seq)) return event;
        const ref = source+'#'+seq;
        const {window_id:id,phase} = event;
        if (isId(id) && typeof phase === 'string') {
            if (event.event === 'window_opened') this.labeled.add(id);
            if (event.event === 'chat') this.phases.set(id,phase);
        }
        const prior = this.events.get(ref);
        if (prior) {
            // A replay can repair an opening after a lookup. Keep the new evidence on
            // the reference without retroactively changing the frozen receipt.
            const link:Fields = {seq,ref};
            for (const key of ['period','observed_window'])
                if (event[key] != null && event[key] !== prior[key]) link[key] = event[key];
            return link;
        }
        this.events.set(ref,event);
        if (event.event === 'chat' && isId(id) && typeof phase === 'string') {
            const {phase:_,...chat} = event;
            return chat;
        }
        return event;
    }

    windowPhases() {
        for (const id of this.labeled) this.phases.delete(id);
        return this.phases.size ? Object.fromEntries(this.phases) : undefined;
    }

    entries(rows:Memory[]) {
        return rows.map(({source,event}) => {
            // Restored hits can predate the current disclosure rules and take precedence over live history.
            const visible = visibleEvent(event);
            if ('period' in event) visible.period = event.period;
            if ('observed_window' in event && (event.event === 'death' || event.event === 'card_revealed'))
                visible.observed_window = event.observed_window;
            return {source,event:this.event(source,visible)};
        });
    }

    // Receipts and the active page already contain their full hits. Only add missing
    // records here, before abbreviated history has a chance to take their place.
    missing(rows:Memory[]) {
        return this.entries(rows).filter(({event}) => !event.ref ||
            'period' in event || 'observed_window' in event);
    }

    retained(pool:RecallLog['evidence']) {
        if (!pool) return;
        const entries = this.missing(pool.entries);
        const snapshots = this.frames(pool.snapshots.filter(frame => !this.snapshots.has(JSON.stringify(frame))));
        if (entries.length || snapshots?.length)
            return {entries:entries.length ? entries : undefined,snapshots:snapshots?.length ? snapshots : undefined};
    }

    frames(frames:Page['snapshots']) {
        return frames?.map(frame => {
            // The full visible payload distinguishes a list change from a same-version window frame.
            const key = JSON.stringify(frame);
            const prior = this.snapshots.get(key);
            if (prior) {
                prior.refId ??= 'snapshot#'+this.nextSnapshot++;
                return {ref:prior.refId};
            }
            const copy:Fields = {...frame};
            this.snapshots.set(key,copy);
            return copy;
        });
    }
}

function recallValue(step:unknown) {
    if (object(step) && step.tool === 'recall' && step.state === 'success' && object(step.value)) return step.value;
}

// Rehosting restores the receipt and the current page from separate JSON records.
function samePayload(a:unknown, b:unknown) {
    return a === b || JSON.stringify(a) === JSON.stringify(b);
}

function promptFeedback(feedback:unknown, records:PromptRecords, window:string):unknown {
    if (!object(feedback)) return feedback;
    const {requestFailed,superseded,...visible} = feedback;
    const {steps,modelBeforeAutomatic:prior,previousBatch} = visible;
    // Internal validation and reconciliation flags must not expand the model's feedback contract.
    const project = (rows:unknown) => Array.isArray(rows) ? rows.map(row => {
        if (!object(row)) return row;
        const {invalid,expiry,invalidated,transportFailure,transportIssue,...step} = row;
        const value = step.value;
        if (step.tool === 'recall') {
            // Old receipts must not reintroduce evicted hits or past snapshots.
            if (feedback.window === window && step.state === 'success' && isRecall(value))
                step.value = {...value,entries:records.entries(value.entries),snapshots:records.frames(value.snapshots)};
            else delete step.value;
        }
        return step;
    }) : rows;
    // An automatic turn with no work inherits the model steps. Keep the error and window
    // but send the identical batch only once, including after a retry in another window.
    const repeated = object(prior) && prior.window === feedback.window && Array.isArray(steps) &&
        Array.isArray(prior.steps) && steps.some(recallValue) && samePayload(steps,prior.steps);
    return {...visible,steps:project(steps),corrections:project(visible.corrections),transportIssues:transportSummaries(visible.transportIssues),
        modelBeforeAutomatic:promptFeedback(repeated ? {...prior,steps:undefined} : prior,records,window),
        previousBatch:promptFeedback(previousBatch,records,window)};
}

function feedbackHasPage(feedback:unknown, search:RecallSearch, page:Page, window:string) {
    if (!object(feedback)) return false;
    const matches = (step:unknown) => {
        const value = recallValue(step);
        return value === page || isRecall(value) && samePayload(searchFields(value),search) &&
            samePayload(value.entries,page.entries) && samePayload(value.snapshots,page.snapshots);
    };
    return [feedback,feedback.modelBeforeAutomatic].some(batch =>
        object(batch) && batch.window === window && Array.isArray(batch.steps) && batch.steps.some(matches));
}

/** Page membership and cursors are computed before compaction. Full hits take priority over snippets. */
export function promptEvidence({history,feedback,recall,page,recalledSnapshots,recallLog,recentEvents,window}:Evidence) {
    const records = new PromptRecords();
    const search = page && searchFields({...page,query:page.query ?? recall});
    const included = page && search && feedbackHasPage(feedback,search,page,window);
    const recalled = !included && page && !page.omittedCount ? records.entries(page.entries) : undefined;
    const snapshots = included && page?.snapshots ? undefined : records.frames(page?.snapshots ?? recalledSnapshots);
    const receipts = promptFeedback(feedback,records,window);
    const recallEvidence = records.retained(recallLog?.evidence);
    const prior = recentEvents && records.missing(recentEvents);
    const streams = history.map(row => {
        const project = (event:Fields) => records.event(row.source,event);
        return {...row,earlier:row.earlier.map(project),recent:row.recent.map(project)};
    });
    return {
        needsGuide:records.needsGuide || !!page?.omittedCount || streams.some(row => row.omittedCount),
        history:streams,windowPhases:records.windowPhases(),recallLog:promptLog(recallLog),
        recalled,recalledSnapshots:snapshots,recallEvidence,recentEvents:prior?.length ? prior : undefined,
        recallPage:page ? {...search,page:page.page,hasEarlier:!!page.next,nextBefore:page.next,
            unknownPeriod:page.unknownPeriod,omittedCount:page.omittedCount} : undefined,
        feedback:receipts || undefined,
    };
}

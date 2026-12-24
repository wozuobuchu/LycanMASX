import { object } from '../../protocol/messages.ts';
import type { recallPage } from './recall.ts';

function recallValue(step:unknown) {
    if (object(step) && step.tool === 'recall' && step.state === 'success' && object(step.value)) return step.value;
}

// Rehosting restores the receipt and the current page from separate JSON records.
function samePayload(a:unknown, b:unknown) {
    return a === b || JSON.stringify(a) === JSON.stringify(b);
}

export function promptFeedback(feedback:unknown):unknown {
    if (!object(feedback)) return feedback;
    const {requestFailed,...visible} = feedback;
    const {steps,modelBeforeAutomatic:prior,previousBatch} = visible;
    // Internal validation and reconciliation flags must not expand the model's feedback contract.
    const project = (rows:unknown) => Array.isArray(rows) ? rows.map(row => {
        if (!object(row)) return row;
        const {invalid,expiry,invalidated,...step} = row;
        return step;
    }) : rows;
    // An automatic turn with no work inherits the model steps. Keep the error and window
    // but send the identical batch only once, including after a retry in another window.
    const repeated = object(prior) && prior.window === feedback.window && Array.isArray(steps) &&
        Array.isArray(prior.steps) && steps.some(recallValue) && samePayload(steps,prior.steps);
    return {...visible,steps:project(steps),corrections:project(visible.corrections),
        modelBeforeAutomatic:promptFeedback(repeated ? {...prior,steps:undefined} : prior),
        previousBatch:promptFeedback(previousBatch)};
}

export function feedbackHasPage(feedback:unknown, query:string, page:ReturnType<typeof recallPage>) {
    if (!object(feedback)) return false;
    const matches = (step:unknown) => {
        const value = recallValue(step);
        return value === page || value?.query === query &&
            samePayload(value.entries,page.entries) && samePayload(value.snapshots,page.snapshots);
    };
    return [feedback,feedback.modelBeforeAutomatic].some(batch =>
        object(batch) && Array.isArray(batch.steps) && batch.steps.some(matches));
}

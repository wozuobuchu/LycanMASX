import type { StepRef } from '../protocol/actions.ts';
import { TOOL_BATCH_LIMIT } from './batches.ts';

const MAX_NOTES = 16;
export const MAX_NOTE_POINTS = 200;
export type Note = {id:number; text:string};
export type NoteEdit = {tool:'append_note'; text:string} | {tool:'update_note'; id:number; text:string} |
    {tool:'delete_note'; id:number};
type NoteReceipt = StepRef & {noteId:number};
export type Notebook = {lastId:number; notes:Note[]; receipts:Record<string,NoteReceipt[]>};
export const emptyNotebook = ():Notebook => ({lastId:0,notes:[],receipts:{}});
type NoteIssue = 'bothNoteBatchesUsed' | 'notesNeed1200Code' | 'notesFullDeleteOrUpdate';
export class InvalidNote extends Error {
    readonly key:NoteIssue;
    constructor(key:NoteIssue) { super(key); this.key = key; }
}
export class ExpiredNote extends Error {}

export function noteReceipt(book:Notebook, window:string, step:StepRef) {
    return book.receipts[window]?.find(r => r.batchId === step.batchId && r.index === step.index);
}

function chargedBatches(book:Notebook, window:string) {
    return new Set(book.receipts[window]?.map(r => r.batchId));
}

export function remainingNoteBatches(book:Notebook, window:string) {
    return TOOL_BATCH_LIMIT - chargedBatches(book,window).size;
}

/** Apply one validated call. A replay returns the original book even if its target is now gone. */
export function editNotebook(book:Notebook, window:string, step:StepRef, edit:NoteEdit):Notebook {
    if (noteReceipt(book,window,step)) return book;
    const index = edit.tool === 'append_note' ? book.notes.length : book.notes.findIndex(n => n.id === edit.id);
    if (index < 0) throw new ExpiredNote('noteIDExpired');
    const batches = chargedBatches(book,window);
    if (!batches.has(step.batchId) && batches.size >= TOOL_BATCH_LIMIT) throw new InvalidNote('bothNoteBatchesUsed');

    const notes = book.notes.slice();
    let lastId = book.lastId;
    if (edit.tool === 'delete_note') {
        notes.splice(index,1);
    } else {
        const text = edit.text.trim();
        if (!text || Array.from(text).length > MAX_NOTE_POINTS) throw new InvalidNote('notesNeed1200Code');
        if (index >= MAX_NOTES) throw new InvalidNote('notesFullDeleteOrUpdate');
        // Replacing the ID also invalidates delayed edits of the previous text.
        lastId = (lastId + 1) >>> 0;
        notes[index] = {id:lastId,text};
    }
    const receipt = {...step,noteId:edit.tool === 'delete_note' ? edit.id : lastId};
    return {notes,lastId,receipts:{...book.receipts,[window]:[...book.receipts[window] ?? [],receipt]}};
}

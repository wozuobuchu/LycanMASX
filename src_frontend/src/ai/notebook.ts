import type { Action } from '../protocol/messages.ts';
import { emptyNotebook, ExpiredNote, InvalidNote, noteReceipt, remainingNoteBatches, type NoteEdit } from '../storage/notebook.ts';
import { RecordingTimeout, type Recordings } from '../storage/recordings.ts';
import type { BatchStep, PendingBatch, StepResult } from './batch.ts';
import type { ToolCall } from './providers.ts';
import { isNote } from './tool-policy.ts';

function noteEdit(call:ToolCall):NoteEdit {
    const {tool,args} = call;
    switch (tool) {
        case 'append_note': return {tool,text:String(args.text)};
        case 'update_note': return {tool,id:Number(args.note_id),text:String(args.text)};
        case 'delete_note': return {tool,id:Number(args.note_id)};
        default: throw new Error('未知笔记工具');
    }
}

/** Each private stream owns a separate queue, including writes that outlive an action window. */
export class SeatNotebook {
    private book = emptyNotebook();
    private queue = Promise.resolve();
    private state:'loading'|'ready'|'error' = 'loading';
    private issue = '';
    // Only completed decisions with unfinished local writes outlive the foreground batch.
    readonly pending:PendingBatch[] = [];

    get busy() { return this.pending.length !== 0; }

    settle(batch:PendingBatch) {
        const index = this.pending.indexOf(batch);
        if (index < 0) return false;
        this.pending.splice(index,1);
        return true;
    }

    get loading() { return this.state === 'loading'; }
    get failed() { return this.state === 'error'; }
    get notes() { return this.book.notes; }
    get status() {
        if (this.busy) return '保存中';
        return this.loading ? '加载中' : this.failed ? this.issue : '就绪';
    }

    async load(archive:Recordings | null | undefined, game:string, stream:string) {
        this.state = 'loading';
        const previous = this.book;
        try {
            const book = await archive?.notebook(game,stream);
            if (!book) throw new Error();
            // A write that finished during this read has already published a newer book.
            if (this.book === previous) { this.book = book; this.state = 'ready'; }
        } catch {
            if (this.book === previous) {
                this.state = 'error';
                this.issue = '笔记读取失败，显示最后确认的版本';
            }
        }
    }

    offer(menu:Action[], window:string, canWrite:boolean) {
        if (this.busy || this.state !== 'ready') return null;
        const remaining = remainingNoteBatches(this.book,window);
        if (canWrite && remaining) {
            // A preceding delete in this reply can make room even when the notebook is full.
            menu.push({action:'append_note'});
            if (this.notes.length) menu.push({action:'update_note'},{action:'delete_note'});
        }
        return remaining;
    }

    /** Replay only pending local writes. The original call index survives sorting and recovery. */
    begin(batch:PendingBatch, archive:Recordings | null | undefined, game:string, stream:string) {
        const jobs = new Map<number,Promise<StepResult>>();
        const write = (call:ToolCall) => {
            const result = this.queue.then(() => this.apply(call,batch.window,archive,game,stream));
            this.queue = result.then(()=>{},()=>{});
            jobs.set(call.index,result);
            return result;
        };
        for (const step of batch.completed) {
            if (step.state === 'note_pending' && isNote(step.tool)) write(step);
        }
        const finish = (steps:BatchStep[]) => Promise.all(steps.map(async step => {
            const work = step.state === 'note_pending' && jobs.get(step.index);
            return work ? {...step,...await work} : step;
        }));
        return {write,finish};
    }

    private async apply(call:ToolCall, window:string, archive:Recordings | null | undefined,
        game:string, stream:string): Promise<StepResult> {
        if (!archive) return {state:'failed',detail:'笔记存储不可用'};
        const step = {batchId:call.batchId!,index:call.index};
        try {
            let saved;
            try {
                saved = await archive.writeNote(game,stream,window,step,noteEdit(call));
            } catch (error) {
                // The transaction may have committed before delivery of the completion event.
                if (!(error instanceof RecordingTimeout)) throw error;
                saved = await archive.notebook(game,stream);
                if (!noteReceipt(saved,window,step)) throw error;
            }
            this.book = saved;
            this.state = 'ready';
            const id = noteReceipt(saved,window,step)!.noteId;
            return {state:'success',detail:call.tool === 'delete_note' ? '笔记已删除' : '笔记已保存',value:{id}};
        } catch (error) {
            if (error instanceof ExpiredNote) return {state:'expired',detail:error.message};
            const detail = error instanceof Error ? error.message : '笔记写入失败';
            if (!(error instanceof InvalidNote)) {
                this.state = 'error';
                this.issue = '笔记写入失败，显示最后确认的版本';
            }
            return {state:'failed',detail};
        }
    }
}

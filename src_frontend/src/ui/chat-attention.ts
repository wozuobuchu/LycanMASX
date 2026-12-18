import { actionKey, canInterruptSpeech } from '../protocol/actions.ts';
import type { Action, Fields } from '../protocol/messages.ts';

/** Editable answers are complete. An optional interruption takes priority only while the player is using it. */
export function pendingChoices(tasks: Action[], submitted: Fields[], windowId: string, expanded?: Action) {
    return tasks.filter(a => a.action !== 'end_speech' &&
        (a === expanded || (!canInterruptSpeech(a) && !(a.action === 'sheriff_candidacy' && !a.standing?.includes(true)))) &&
        !submitted.some(row => row.action === a.action &&
            (a.skill_instance_id === undefined || a.skill_instance_id === row.skill_instance_id) &&
            (a.decision_id === undefined || a.decision_id === row.decision_id)))
        .map(a => windowId + ':' + actionKey(a));
}

type Entry = { id:string; live?:boolean; kind:string; m:Fields };

/** One per chat scope. Remember message IDs for the duration of the retained history. */
export class ChatAttention {
    private initial = true;
    private tasks: string[] = [];
    private delivered = new Set<string>();
    private deferred = new Map<string,string>();

    update(groups:Record<string, Entry[]>, seen:Record<string,string>, user:string, tasks:string[], hiddenIds:string[] = []) {
        const arrivals = new Map<string,string>();
        // A temporary permission change must not turn old private messages into new arrivals.
        const delivered = new Set(hiddenIds);
        for (const [channel, lines] of Object.entries(groups)) {
            for (const line of lines) {
                if (line.kind !== 'chat') continue;
                delivered.add(line.id);
                if (this.initial || !line.live || !line.m.sender || line.m.sender === user || this.delivered.has(line.id)) continue;
                arrivals.set(channel,line.id);
            }
        }
        this.delivered = delivered;
        this.initial = false;
        const interrupt = tasks.some(key => !this.tasks.includes(key));
        this.tasks = tasks;
        for (const [channel,id] of arrivals) this.deferred.set(channel,id);
        for (const [channel,id] of this.deferred) {
            const lines = groups[channel];
            if (!lines || !delivered.has(id) || lines.findIndex(l => l.id === id) <= lines.findIndex(l => l.id === seen[channel])) {
                this.deferred.delete(channel);
            }
        }
        if (tasks.length) return interrupt ? {fold:true} : undefined;
        const channel = this.deferred.keys().next().value;
        this.deferred.clear();
        return channel ? {fold:false,channel} : undefined;
    }
}

import { Language, translator, type Translate } from '../i18n/index.ts';
import type { Waters } from '../protocol/history.ts';
import type { Memory } from './context/history.ts';
import { validEntries, type RecallLog } from './context/recall-log.ts';
import type { Feedback } from './decision-feedback.ts';
import type { Discussion } from './discussion.ts';
import type { Listening } from './listening.ts';
import { SeatNotebook } from './notebook.ts';
import { SpeechPreference } from './speech-direction.ts';

const RECENT_LIMIT = 24;

/** Shared only across windows of one player, game and private stream. */
export class GameMemory {
    private readonly recent = new Map<string,Memory>();
    readonly key:string;
    readonly notebook:SeatNotebook;
    readonly text:Translate;
    readonly language:Language;
    readonly speech:SpeechPreference;
    reviewed:Waters = {};
    feedback?:Feedback;
    listening?:Listening;
    discussion?:Discussion;
    constructor(key:string, language:Language = Language.Simplified, speech = new SpeechPreference()) {
        this.key = key;
        this.speech = speech;
        this.language = language;
        this.text = translator(language);
        this.notebook = new SeatNotebook(this.text);
    }

    // Only a successful lookup refreshes recency. Rendering the prompt never does.
    private remember(row:Memory) {
        const key = row.source+'#'+row.event.seq;
        this.recent.delete(key);
        this.recent.set(key,row);
        if (this.recent.size > RECENT_LIMIT) this.recent.delete(this.recent.keys().next().value!);
    }

    /** Merge the departing window in lookup order, including later hits on older events. */
    rememberWindow(log:RecallLog) {
        const entries = log.evidence?.entries;
        if (!entries) return;
        for (const call of log.calls) {
            if (call.state !== 'success' || !call.hits) continue;
            for (const index of call.hits.entries) this.remember(entries[index]);
        }
    }

    /** Checkpoints and prompts receive an ordered snapshot, never the mutable index. */
    get recentEvents() {
        return this.recent.size ? Array.from(this.recent.values()) : undefined;
    }

    restoreEvents(rows:unknown) {
        if (validEntries(rows)) for (const row of rows) this.remember(row);
    }

    promptMemory() {
        return {notes:this.notebook.notes,noteStatus:this.notebook.status,recentEvents:this.recentEvents};
    }
}

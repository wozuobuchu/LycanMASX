import { isId, object, type Credentials } from '../messages.ts';
import type { Intent, LateReceipt } from './types.ts';

/** One pending slot and one sequence watermark per authenticated identity. */
export class ActionStorage {
    private key = '';
    private memory?: {key:string; sequence?:{game:string; value:bigint}; intent?:Intent};

    /** A reconnect can outlive a failed sessionStorage write or several failed handshakes. */
    constructor(previous?: ActionStorage) {
        const saved = previous?.memory;
        if (saved) this.memory = {...saved,intent:saved.intent && {...saved.intent}};
    }

    open(endpoint:string, credentials:Credentials) {
        const key = JSON.stringify(['lycan:pending',endpoint,credentials.recordingKey,credentials.user_id]);
        if (this.key === key) return;
        this.key = key;
        if (this.memory?.key !== key) this.memory = {key,sequence:this.sequence(),intent:this.intent()};
        return this.memory;
    }

    private sequence() {
        try {
            const last = JSON.parse(sessionStorage.getItem('lycan:sequence:'+this.key) ?? 'null');
            if (Array.isArray(last) && typeof last[0] === 'string' && isId(last[1]))
                return {game:last[0], value:BigInt(last[1])};
        } catch { /* A pending command and its board can still establish the sequence. */ }
    }

    saveSequence(game:string, sequence:string) {
        if (!this.key || !isId(sequence)) return;
        if (this.memory) this.memory.sequence = {game,value:BigInt(sequence)};
        try { sessionStorage.setItem('lycan:sequence:'+this.key,JSON.stringify([game,sequence])); }
        catch { /* Continue with the in-memory sequence. */ }
    }

    private intent() {
        try {
            const saved = JSON.parse(sessionStorage.getItem(this.key) ?? 'null');
            if (!object(saved) || !object(saved.action) || !object(saved.args) || typeof saved.id !== 'string' || typeof saved.key !== 'string'
                || !isId(saved.room) || !isId(saved.stream) || (saved.sequence !== undefined && !isId(saved.sequence))
                || (saved.awaitingSequence !== undefined && (saved.awaitingSequence !== true || saved.sequence !== undefined))
                || (saved.before !== null && !isId(saved.before))
                || !Number.isSafeInteger(saved.attempts) || Number(saved.attempts) < 0) return;
            return saved as Intent;
        } catch { /* Ignore incomplete state. */ }
    }

    save(intent?:Intent, previous?:Intent) {
        if (this.memory) this.memory.intent = intent;
        try {
            // An older connection can finish reading history after its successor has already sent a new step.
            if (previous && JSON.parse(sessionStorage.getItem(this.key) ?? 'null')?.id !== previous.id) return;
            if (intent) sessionStorage.setItem(this.key,JSON.stringify(intent));
            else sessionStorage.removeItem(this.key);
        } catch { /* The in-memory queue remains usable with storage disabled. */ }
    }

    saveLate(intent:Intent, late?:LateReceipt) {
        const storageKey = this.key;
        void late?.then(reply => {
            if (!reply) return;
            if (this.memory?.intent?.id === intent.id) this.memory.intent.verified = reply;
            try {
                // A later command owns the slot as soon as it starts. Never overwrite its pending write.
                if (JSON.parse(sessionStorage.getItem(storageKey) ?? 'null')?.id === intent.id)
                    sessionStorage.setItem(storageKey,JSON.stringify({...intent,verified:reply}));
            } catch { /* The live step still receives its result. */ }
        });
    }
}

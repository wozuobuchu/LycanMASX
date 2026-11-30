import { isId, object } from '../protocol/messages';

type Card = {role: string; copy: number; observedVersion: string};
const storageKey = 'lycan:locked-card';

export class DeckLock {
    card = $state.raw<Card | null>(null);

    constructor(private scope: string, deck: Record<string, number>, private resetAt: string, private snapshotVersion: () => string) {
        try {
            const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
            if (saved?.scope !== scope) return;
            const card = saved.card;
            if (object(card) && isId(card.observedVersion) && BigInt(card.observedVersion) >= BigInt(resetAt)
                && typeof card.role === 'string' && typeof card.copy === 'number'
                && Number.isInteger(card.copy) && card.copy >= 0 && card.copy < deck[card.role])
                this.card = {role:card.role, copy:card.copy, observedVersion:card.observedVersion};
            else sessionStorage.removeItem(storageKey);
        } catch { /* Selection remains available without browser storage. */ }
    }

    toggle(role: string, copy: number) {
        const observedVersion = this.snapshotVersion();
        if (BigInt(observedVersion) < BigInt(this.resetAt)) return;
        this.card = this.card?.role === role && this.card.copy === copy ? null : {role, copy, observedVersion};
        try {
            if (this.card) sessionStorage.setItem(storageKey, JSON.stringify({scope:this.scope, card:this.card}));
            else sessionStorage.removeItem(storageKey);
        } catch { /* Keep the selection in memory. */ }
    }
}

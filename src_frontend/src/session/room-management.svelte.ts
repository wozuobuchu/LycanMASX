import type { GameClient } from '../protocol/client';
import type { Progress } from '../protocol/connection';
import { GameError, type Pair } from '../protocol/messages';
import { roomResult, type RoomWrite } from '../protocol/room-result';

type Pending = {key:string; write:RoomWrite};
export type ManagementState = 'idle'|'sending'|'checking'|'accepted'|'unconfirmed';
function storageKey(client:GameClient) {
    return JSON.stringify(['lycan:room-request',client.endpoint,client.credentials?.recordingKey]);
}

export class RoomManagement {
    private pending = $state.raw<Pending>();
    state = $state<ManagementState>('idle');
    get joining() { return this.pending?.write.op === 'join_room'; }

    reset() {
        this.pending = undefined;
        this.state = 'idle';
    }

    invalidateIdentity() {
        if (this.pending) this.finish(this.pending,'unconfirmed');
    }

    restore(client:GameClient) {
        const key = storageKey(client);
        try {
            const write = JSON.parse(sessionStorage.getItem(key) ?? 'null');
            if (write && typeof write.op === 'string') {
                this.pending = {key,write};
                this.state = 'checking';
            }
        } catch { /* An automatic reconnect can still verify the in-memory write. */ }
    }

    check(room:string|null, pair:Pair|null) {
        if (!this.pending || this.state !== 'checking') return;
        const result = roomResult(this.pending.write,room,pair);
        if (result !== 'waiting') this.finish(this.pending,result === 'accepted' ? 'accepted' : 'unconfirmed');
    }

    private finish(pending:Pending, state:ManagementState) {
        // A replacement login may already own a new write at the same key.
        if (this.pending !== pending) return;
        this.pending = undefined;
        this.state = state;
        try { sessionStorage.removeItem(pending.key); } catch { /* Keep the in-memory result. */ }
    }

    async send(client:GameClient, write:RoomWrite, progress:Progress) {
        if (this.pending) throw new GameError('busy');
        const pending = this.pending = {key:storageKey(client),write};
        this.state = 'sending';
        try {
            const reply = await client.request(write.op,write.fields,(sending,request) => {
                if (sending && this.pending === pending) {
                    write.request = request;
                    try { sessionStorage.setItem(pending.key,JSON.stringify(write)); } catch { /* Storage disabled. */ }
                }
                progress(sending);
            });
            this.finish(pending,'idle');
            return reply;
        } catch (error) {
            if (this.pending === pending && error instanceof GameError &&
                ['timeout','disconnected','cancelled','replaced'].includes(error.code)) this.state = 'checking';
            else this.finish(pending,'idle');
            throw error;
        }
    }
}

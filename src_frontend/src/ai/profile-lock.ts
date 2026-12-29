import type { Pair } from '../protocol/messages.ts';
import type { Profile } from './profiles.ts';
import { isLanguage, type Language } from '../i18n/index.ts';
import { storedIdentity } from '../protocol/servers.ts';
import { providers, type Provider } from './providers.ts';

function bindingKey(endpoint:string,identity:string|undefined,id:string) {
    return JSON.stringify(['lycan:host:profile',endpoint,identity,id]);
}

// A deleted or tab-only profile can still have an authenticated seat. Expose it only
// in the matching room's dispatcher. No provider key is ever kept in the binding.
export function recoverableSeats(endpoint:string,pair:Pair,known:ReadonlySet<string>):Profile[] {
    const {room}=pair;
    if (!room.running || !room.game_id) return [];
    const result:Profile[]=[];
    const prefix=JSON.stringify(['lycan:bot',endpoint]).slice(0,-1)+',';
    try {
        for (let i=0;i<sessionStorage.length;i++) {
            const key=sessionStorage.key(i);
            if (!key?.startsWith(prefix)) continue;
            try {
                const id=JSON.parse(key)[2];
                if (typeof id!=='string' || known.has(id)) continue;
                const credential=storedIdentity(endpoint,id);
                const member=room.members.find(m=>m.user_id===credential?.user_id);
                if (!credential || !member || member.seat===null) continue;
                const identity=credential.recordingKey;
                const saved=JSON.parse(localStorage.getItem(bindingKey(endpoint,identity,id)) ?? 'null');
                if (saved?.game!==room.game_id || saved.room!==room.room_id || !isLanguage(saved.language) ||
                    !Object.hasOwn(providers,saved.provider)) continue;
                const provider=saved.provider as Provider;
                result.push({id,nickname:member.name,provider,language:saved.language,
                    revision:'',apiKey:'',model:'',reasoningEffort:providers[provider].defaultEffort,
                    recoveryOnly:{identity,room:room.room_id,game:room.game_id}});
            } catch { /* Skip a corrupt identity independently. */ }
        }
    } catch { /* Without access to this tab's identity no reconnect is possible. */ }
    return result;
}

/** Pin a version, never credentials. A lost connection is not evidence that a game ended. */
export class ProfileLock {
    private scope?:string;
    private revision?:string;
    private beforeDeal?:string;
    language?:Language;

    observe(pair:Pair, endpoint:string, identity:string|undefined, profile:Profile) {
        const {room,self}=pair;
        const participant=JSON.stringify([endpoint,identity,room.room_id,self.user_id,profile.id]);
        const key=bindingKey(endpoint,identity,profile.id);
        if (!room.running) {
            this.beforeDeal=participant;
            if (this.active) {
                this.scope = this.revision = this.language = undefined;
                try { localStorage.removeItem(key); } catch { /* Storage may be unavailable. */ }
            }
            return;
        }
        if (!self.current_game) return;
        const scope = JSON.stringify([participant,room.game_id,self.private_stream_id]);
        if (scope === this.scope) return;
        this.scope = scope;
        const presentBeforeDeal = this.beforeDeal===participant && !profile.recoveryOnly;
        this.beforeDeal=undefined;
        this.revision=this.language=undefined;
        // A replacement tab may have hosted the deal while this pre-deal connection was offline.
        // The binding for this exact seat takes precedence over either tab's current library.
        try {
            const saved=JSON.parse(localStorage.getItem(key) ?? 'null');
            if (saved?.scope===scope) {
                if (typeof saved.revision==='string' && isLanguage(saved.language)) {
                    this.revision=saved.revision;
                    this.language=saved.language;
                }
                return;
            }
        } catch { /* A host present at the deal can still pin its in-memory version. */ }
        if (!presentBeforeDeal) return;
        this.revision=profile.revision;
        this.language=profile.language;
        try {
            localStorage.setItem(key,JSON.stringify({scope,revision:this.revision,language:this.language,
                provider:profile.provider,room:room.room_id,game:room.game_id}));
        } catch { /* A later host without this binding can only use automatic actions. */ }
    }

    get active() { return this.scope !== undefined; }
    matches(profile:Profile) { return !profile.recoveryOnly && (!this.active || (!!this.revision && this.revision===profile.revision && this.language===profile.language)); }
}

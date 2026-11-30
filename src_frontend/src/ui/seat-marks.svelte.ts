import { isId, object, type Credentials } from '../protocol/messages';

export const identityMarks = [
    {id:'villager', label:'平民', short:'民'},
    {id:'divine', label:'神职', short:'神'},
    {id:'wolf', label:'狼人', short:'狼'},
    {id:'unsure', label:'存疑', short:'？'},
] as const;
export type IdentityMark = typeof identityMarks[number];

const storageKey = 'lycan:seat-marks';

// Earlier pages scoped marks by numeric IDs alone. Only a verified local reconnect can adopt them.
export function upgradeSeatMarks(endpoint:string, identity:Credentials, reconnect:boolean) {
    try {
        const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
        if (!saved) return;
        const scope = JSON.parse(saved.scope);
        if (!Array.isArray(scope) || scope.length !== 4 || scope[0] !== endpoint || scope[1] !== identity.user_id) return;
        if (reconnect) {
            saved.scope = JSON.stringify([...scope,identity.recordingKey]);
            sessionStorage.setItem(storageKey,JSON.stringify(saved));
        } else sessionStorage.removeItem(storageKey);
    } catch { /* A missing or unreadable mark cannot affect login. */ }
}

export class SeatMarks {
    private byPlayer = $state<Partial<Record<string, IdentityMark['id']>>>({});

    constructor(private scope:string) {
        try {
            const saved = JSON.parse(sessionStorage.getItem(storageKey) ?? 'null');
            if (!object(saved) || saved.scope !== scope || !object(saved.marks)) return;
            for (const [id, value] of Object.entries(saved.marks)) {
                const mark = identityMarks.find(mark => mark.id === value);
                if (isId(id) && mark) this.byPlayer[id] = mark.id;
            }
        } catch { /* The table can run without browser storage. */ }
    }

    get(id:string) {
        return identityMarks.find(mark => mark.id === this.byPlayer[id]);
    }

    set(id:string, mark:IdentityMark | null) {
        if (mark) this.byPlayer[id] = mark.id;
        else delete this.byPlayer[id];
        try {
            sessionStorage.setItem(storageKey, JSON.stringify({scope:this.scope, marks:this.byPlayer}));
        } catch { /* Keep the current game's marks in memory. */ }
    }
}

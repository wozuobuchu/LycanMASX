import type { Fields } from '../../protocol/messages.ts';
import type { HistoryEntry } from '../../protocol/history.ts';
import { judgeEvent, periodOf, type Period } from '../judge-events.ts';
import type { ChatChannel } from './channels.ts';

export const systemMessages:Record<string,string> = {
    member_joined:'加入了房间', member_left:'离开了房间', member_kicked:'已被移出', host_changed:'成为房主',
};
type Line = {id:string; live?:boolean; m:Fields; kind:'system'|'judge'|'chat'; text?:string};
type Groups = Record<string,Line[]>;

/** Require both the right transport stream and a currently visible channel. */
export function chatHistory(tabs:ChatChannel[], history:HistoryEntry[], roomMessages:Fields[]) {
    const groups:Groups = Object.fromEntries(tabs.map(t => [t.key,[]]));
    const hiddenIds:string[] = [];
    let period:Period|undefined = history[0]?.stream === 'public' && history[0].event.seq === '1' ? 'start' : undefined;

    function append(m:Fields, id:string, stream:'public'|'private'|'room', live:boolean) {
        const event = String(m.event);
        if (event === 'chat') {
            let key:string | undefined;
            if (stream === 'room' || stream === 'public' && m.channel === 'game') key = 'main';
            if (stream === 'private') {
                if (m.channel === 'collaboration') key = 'invite/'+m.decision_id;
                if (m.channel === 'faction' || m.channel === 'spectator') key = m.channel;
            }
            if (key && groups[key]) groups[key].push({m,id,live,kind:'chat'});
            else if (live) hiddenIds.push(id);
        } else if (stream !== 'private' && Object.hasOwn(systemMessages,event)) {
            groups.main.push({m,id,kind:'system'});
        } else if (stream === 'public') {
            const item = judgeEvent(m,period);
            if (item) groups.main.push({m,id,kind:'judge',text:item.text});
            if (event === 'window_opened') period = periodOf(m) ?? period;
        }
    }
    for (const row of history) append(row.event,row.stream+'/'+row.event.seq,row.stream,row.live === true);
    for (const m of roomMessages) append(m,'room/'+m.local_index,'room',true);
    return {groups,hiddenIds};
}

export function unreadCounts(groups:Groups, seen:Record<string,string>) {
    return Object.fromEntries(Object.entries(groups).map(([key,items]) => {
        const last = seen[key];
        const index = last === undefined ? -1 : items.findIndex(line => line.id === last);
        return [key,items.length-index-1];
    }));
}

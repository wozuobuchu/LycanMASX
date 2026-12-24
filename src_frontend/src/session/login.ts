import { saveIdentity, storedIdentity } from '../protocol/servers';
import type { Credentials, Registration } from '../protocol/messages';

/** Identity storage is partitioned by endpoint and the hosted profile, if any. */
export function loginIdentity(endpoint:string, profile?:string, name?:Registration|string, supplied?:Credentials) {
    const saved = () => storedIdentity(endpoint,profile);
    const identity = supplied ?? (name === undefined ? saved() : null);
    if (!identity && name === undefined) return;
    const pausedKey = profile ? JSON.stringify(['lycan:bot-paused',endpoint,profile]) : 'lycan:paused:'+endpoint;
    if (!profile) sessionStorage.setItem('lycan:server',endpoint);
    sessionStorage.removeItem(pausedKey);
    return {
        login:identity ?? name!,
        pause:() => sessionStorage.setItem(pausedKey,'1'),
        reconnect:() => !!identity && (!supplied || saved()?.recordingKey === supplied.recordingKey),
        canRetry() {
            const previous = saved();
            return !!previous && (!supplied || previous.token === supplied.token);
        },
        save(value:Credentials|null) {
            if (!supplied || value || saved()?.token === supplied.token) saveIdentity(endpoint,value,profile);
        },
    };
}

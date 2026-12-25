import { GameError, isId, object, type Credentials } from './messages.ts';

export function serverAddress(hostname: string, port: string, secure: boolean) {
    const host = hostname.trim();
    if (!/^[0-9]+$/.test(port) || Number(port) < 1 || Number(port) > 65535) throw new GameError('invalid_port');
    if (!host || /[\s/@?#%\\]/.test(host)) throw new GameError('invalid_host');
    const literal = host.includes(':') ? (host.startsWith('[') ? host : '[' + host + ']') : host;
    if (!host.includes(':') && (/^[\d.]+$/.test(host) && !/^(?:\d{1,3}\.){3}\d{1,3}$/.test(host)
        || host.split('.').some(label => !/^[\p{L}\p{N}](?:[\p{L}\p{N}-]{0,61}[\p{L}\p{N}])?$/u.test(label)))) throw new GameError('invalid_host');
    if (/^[\d.]+$/.test(host) && host.split('.').some(octet => String(Number(octet)) !== octet || Number(octet) > 255)) throw new GameError('invalid_host');
    try {
        const url = new URL((secure ? 'wss://' : 'ws://') + literal + ':' + Number(port) + '/ws/game');
        if (url.hostname.length > 253 || /^[\d.]+$/.test(url.hostname) && url.hostname !== host) throw new GameError('invalid_host');
        return url.href;
    }
    catch { throw new GameError('invalid_host'); }
}

function readCredentials(raw: string | null, id?: string): Credentials | null {
    try {
        const data: unknown = JSON.parse(raw ?? 'null');
        return object(data) && isId(data.user_id) && (id === undefined || data.user_id === id)
            && typeof data.token === 'string' && /^[a-f0-9]{64}$/.test(data.token)
            && typeof data.recordingKey === 'string' ? data as Credentials : null;
    } catch { return null; }
}

export function sessionItem(key:string) {
    try { return sessionStorage.getItem(key); } catch { return null; }
}

export function storedIdentity(endpoint: string, profile?: string): Credentials | null {
    try { return readIdentity(endpoint,profile); } catch { return null; }
}

function readIdentity(endpoint:string,profile?:string): Credentials | null {
    if (!profile) {
        const id = sessionStorage.getItem('lycan:user:' + endpoint);
        return isId(id) ? readCredentials(sessionStorage.getItem(JSON.stringify(['lycan:human',endpoint,id])),id) : null;
    }
    const slot = JSON.stringify(['lycan:bot',endpoint,profile]);
    const saved = sessionStorage.getItem(slot);
    if (!isId(saved)) return readCredentials(saved);

    // Older pages stored a profile pointer and a shared record keyed by the server's numeric ID.
    const prefix = JSON.stringify(['lycan:bot',endpoint]).slice(0,-1) + ',';
    for (let i = 0; i < sessionStorage.length; i++) {
        const other = sessionStorage.key(i);
        if (other !== slot && other?.startsWith(prefix) && sessionStorage.getItem(other) === saved) return null;
    }
    const identity = readCredentials(sessionStorage.getItem(JSON.stringify(['lycan:bot-session',endpoint,saved])),saved);
    if (identity) saveIdentity(endpoint,identity,profile);
    return identity;
}

export function saveIdentity(endpoint: string, identity: Credentials | null, profile?: string) {
    if (profile) {
        const slot = JSON.stringify(['lycan:bot',endpoint,profile]);
        const previous = sessionStorage.getItem(slot);
        if (identity) sessionStorage.setItem(slot,JSON.stringify(identity));
        else sessionStorage.removeItem(slot);
        if (isId(previous)) sessionStorage.removeItem(JSON.stringify(['lycan:bot-session',endpoint,previous]));
        return;
    }
    const active = 'lycan:user:' + endpoint;
    if (identity) {
        sessionStorage.setItem(JSON.stringify(['lycan:human', endpoint, identity.user_id]), JSON.stringify(identity));
        sessionStorage.setItem(active, identity.user_id);
    } else {
        sessionStorage.removeItem(JSON.stringify(['lycan:human', endpoint, sessionStorage.getItem(active)]));
        sessionStorage.removeItem(active);
    }
}

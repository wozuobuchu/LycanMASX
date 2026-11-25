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

export function storedIdentity(endpoint: string): Credentials | null {
    const id = sessionStorage.getItem('lycan:user:' + endpoint);
    if (!isId(id)) return null;
    try {
        const data: unknown = JSON.parse(sessionStorage.getItem(JSON.stringify(['lycan:human', endpoint, id])) ?? 'null');
        return object(data) && data.user_id === id && typeof data.token === 'string' && /^[a-f0-9]{64}$/.test(data.token)
            && typeof data.recordingKey === 'string' ? data as Credentials : null;
    } catch { return null; }
}

export function saveIdentity(endpoint: string, identity: Credentials | null) {
    const active = 'lycan:user:' + endpoint;
    if (identity) {
        sessionStorage.setItem(JSON.stringify(['lycan:human', endpoint, identity.user_id]), JSON.stringify(identity));
        sessionStorage.setItem(active, identity.user_id);
    } else {
        sessionStorage.removeItem(JSON.stringify(['lycan:human', endpoint, sessionStorage.getItem(active)]));
        sessionStorage.removeItem(active);
    }
}

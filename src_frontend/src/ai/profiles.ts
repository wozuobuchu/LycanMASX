import { providers, type ModelConfig } from './providers.ts';
import { bytes, localId } from '../protocol/messages.ts';

export type Profile = ModelConfig & { id: string; nickname: string; revision: string };
let connection: Promise<IDBDatabase> | undefined;

function database() {
    connection ??= new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('lycan-ai-profiles', 2);
        request.onupgradeneeded = event => {
            if (event.oldVersion === 1) request.result.deleteObjectStore('profiles');
            request.result.createObjectStore('profiles', { keyPath: 'id' });
        };
        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => { db.close(); connection = undefined; };
            resolve(db);
        };
        request.onerror = () => reject(new Error('无法打开本机 AI 配置'));
    }).catch(error => { connection = undefined; throw error; });
    return connection;
}

export async function profiles(): Promise<Profile[]> {
    const db = await database();
    return new Promise((resolve, reject) => {
        const request = db.transaction('profiles').objectStore('profiles').getAll();
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error('读取配置失败'));
    });
}

// Compare and write inside one transaction so a stale editor cannot replace another tab's key.
async function replace(profile: Profile, next?: Profile) {
    const db = await database();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('profiles', 'readwrite');
        const store = tx.objectStore('profiles');
        const get = store.get(profile.id);
        get.onsuccess = () => {
            if ((get.result?.revision ?? '') !== profile.revision) { tx.abort(); return; }
            if (next) store.put(next); else store.delete(profile.id);
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(new Error('保存失败或配置已更新，请重新加载'));
    });
}

export function modelConfig({provider, model, apiKey}: Profile): ModelConfig {
    return {provider, model, apiKey};
}

export async function saveProfile(profile: Profile) {
    if (!Object.hasOwn(providers, profile.provider) || !profile.model.trim() || !profile.apiKey.trim() ||
        !profile.nickname.trim() || bytes(profile.nickname) > 16) throw new Error('请填写厂商、模型、Key 及 1–16 字节的昵称');
    const next = {...profile,revision:localId()};
    await replace(profile,next);
    return next;
}

export function deleteProfile(profile: Profile) { return replace(profile); }

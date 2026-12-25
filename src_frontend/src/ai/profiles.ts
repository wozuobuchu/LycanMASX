import { isLanguage } from '../i18n/index.ts';
import { uiError } from '../i18n/ui.ts';
import { validEffort, type ModelConfig } from './providers.ts';
import { bytes, localId } from '../protocol/messages.ts';

export type Profile = ModelConfig & { id: string; nickname: string; revision: string;
    recoveryOnly?: {identity:string; room:string; game:string} };
let connection: Promise<IDBDatabase> | undefined;

function database() {
    connection ??= new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open('lycan-ai-profiles', 4);
        request.onupgradeneeded = ({oldVersion}) => {
            // Version 3 was also used by early multilingual builds. Keep their profiles.
            if (oldVersion === 3) {
                const scan = request.transaction!.objectStore('profiles').openCursor();
                scan.onsuccess = () => {
                    const cursor = scan.result;
                    if (!cursor) return;
                    if (!isLanguage(cursor.value.language)) cursor.delete();
                    cursor.continue();
                };
                return;
            }
            if (request.result.objectStoreNames.contains('profiles')) request.result.deleteObjectStore('profiles');
            request.result.createObjectStore('profiles', { keyPath: 'id' });
        };
        request.onsuccess = () => {
            const db = request.result;
            db.onversionchange = () => { db.close(); connection = undefined; };
            resolve(db);
        };
        request.onerror = () => reject(uiError('cannotOpenLocalAIProfiles'));
    }).catch(error => { connection = undefined; throw error; });
    return connection;
}

export async function profiles(): Promise<Profile[]> {
    const db = await database();
    return new Promise((resolve, reject) => {
        const request = db.transaction('profiles').objectStore('profiles').getAll();
        request.onsuccess = () => resolve(request.result.filter(profile => isLanguage(profile.language) && validEffort(profile.provider, profile.reasoningEffort)));
        request.onerror = () => reject(uiError('failedToReadProfiles'));
    });
}

// Compare and write inside one transaction so a stale editor cannot replace another tab's key.
async function replace(profile: Profile, next?: Profile, allowed?:()=>boolean) {
    const db = await database();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('profiles', 'readwrite');
        const store = tx.objectStore('profiles');
        const get = store.get(profile.id);
        get.onsuccess = () => {
            if ((allowed && !allowed()) || (get.result?.revision ?? '') !== profile.revision) { tx.abort(); return; }
            if (next) store.put(next); else store.delete(profile.id);
        };
        tx.oncomplete = () => resolve();
        tx.onabort = () => reject(uiError('saveFailedOrProfileChanged'));
    });
}

export function modelConfig({language, provider, model, apiKey, reasoningEffort}: Profile): ModelConfig {
    return {language, provider, model, apiKey, reasoningEffort};
}

export async function saveProfile(profile: Profile, allowed?:()=>boolean) {
    if (profile.recoveryOnly || !isLanguage(profile.language) || !validEffort(profile.provider, profile.reasoningEffort) || !profile.model.trim() || !profile.apiKey.trim() ||
        !profile.nickname.trim() || bytes(profile.nickname) > 16) throw uiError('enterProviderModelKeyAnd');
    const next = {...profile,revision:localId()};
    await replace(profile,next,allowed);
    return next;
}

export function deleteProfile(profile: Profile, allowed?:()=>boolean) { return replace(profile,undefined,allowed); }

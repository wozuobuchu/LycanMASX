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
        request.onupgradeneeded = () => {
            // Discard every pre-v4 credential, including multilingual v3 builds.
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

function currentFormat(profile:Profile) {
    return profile && !profile.recoveryOnly && isLanguage(profile.language) &&
        validEffort(profile.provider,profile.reasoningEffort) &&
        [profile.id,profile.model,profile.nickname,profile.apiKey].every(value => typeof value === 'string' && value.trim()) &&
        bytes(profile.nickname) <= 16;
}

function storedProfile(profile:Profile) {
    return currentFormat(profile) && typeof profile.revision === 'string' && !!profile.revision;
}

export async function profiles(): Promise<Profile[]> {
    const db = await database();
    return new Promise((resolve, reject) => {
        // Earlier clients could hide obsolete keys in an already upgraded store.
        const tx = db.transaction('profiles','readwrite');
        const scan = tx.objectStore('profiles').openCursor();
        const result:Profile[] = [];
        scan.onsuccess = () => {
            const cursor = scan.result;
            if (!cursor) return;
            if (storedProfile(cursor.value)) result.push(cursor.value);
            else cursor.delete();
            cursor.continue();
        };
        tx.oncomplete = () => resolve(result);
        tx.onabort = () => reject(uiError('failedToReadProfiles'));
    });
}

// Compare and write inside one transaction so a stale editor cannot replace another tab's key.
async function replace(profile: Profile, next?: Profile, allowed?:()=>boolean) {
    const db = await database();
    await new Promise<void>((resolve, reject) => {
        const tx = db.transaction('profiles', 'readwrite');
        const store = tx.objectStore('profiles');
        const get = store.get(profile.id);
        let obsolete = false;
        get.onsuccess = () => {
            if (get.result !== undefined && !storedProfile(get.result)) {
                // Commit the cleanup, but never let a stale editor recreate the record.
                obsolete = true;
                store.delete(profile.id);
                return;
            }
            if ((allowed && !allowed()) || (get.result?.revision ?? '') !== profile.revision) { tx.abort(); return; }
            if (next) store.put(next); else store.delete(profile.id);
        };
        tx.oncomplete = () => obsolete ? reject(uiError('saveFailedOrProfileChanged')) : resolve();
        tx.onabort = () => reject(uiError('saveFailedOrProfileChanged'));
    });
}

export function modelConfig({language, provider, model, apiKey, reasoningEffort}: Profile): ModelConfig {
    return {language, provider, model, apiKey, reasoningEffort};
}

export async function saveProfile(profile: Profile, allowed?:()=>boolean) {
    if (!currentFormat(profile)) throw uiError('enterProviderModelKeyAnd');
    const next = {...profile,revision:localId()};
    await replace(profile,next,allowed);
    return next;
}

export function deleteProfile(profile: Profile, allowed?:()=>boolean) { return replace(profile,undefined,allowed); }

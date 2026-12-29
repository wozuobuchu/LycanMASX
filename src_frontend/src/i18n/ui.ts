import { createSubscriber } from 'svelte/reactivity';
import { browserLanguage, dictionaries, isLanguage, Language, translator, type Arguments, type Message, type PlainMessage } from './index.ts';

const preferenceKey = 'lycan:language';
function stored() {
    if (typeof window === 'undefined') return null;
    try {
        const value = localStorage.getItem(preferenceKey);
        if (isLanguage(value)) return value;
    } catch { /* A private window can deny storage. */ }
    return null;
}
function detect() {
    if (typeof window === 'undefined') return Language.Simplified;
    return browserLanguage(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

let manual = stored();
let current = manual ?? detect();
let translate = translator(current);
let update: (()=>void) | undefined;
const subscribe = createSubscriber(refresh => {
    update = refresh;
    return () => { update = undefined; };
});

export function uiLanguage() { subscribe(); return current; }
export function uiPreference() { subscribe(); return manual; }
export function t<K extends Message>(key:K,...args:Arguments<K>) {
    subscribe();
    return translate<K>(key,...args);
}

function apply() {
    current = manual ?? detect();
    translate = translator(current);
    document.documentElement.lang = current;
    document.title = dictionaries[current].messages.gameTitle;
    update?.();
}
export function setLanguage(value:Language|null) {
    manual = value;
    try {
        if (value) localStorage.setItem(preferenceKey,value);
        else localStorage.removeItem(preferenceKey);
    } catch { /* The tab still keeps its choice. */ }
    apply();
}
export function watchLanguage() {
    apply();
    const change = () => { if (!manual) apply(); };
    window.addEventListener('languagechange',change);
    return () => window.removeEventListener('languagechange',change);
}

/** Keep protocol keys stable and subscribe only when a label is read. */
export function localized<K extends string>(keys:Record<K,PlainMessage|(()=>string)>) {
    const result = {} as Record<K,string>;
    for (const id of Object.keys(keys) as K[]) {
        const key:PlainMessage|(()=>string)=keys[id];
        Object.defineProperty(result,id,{enumerable:true, get:typeof key==='function' ? key : ()=>dictionaries[uiLanguage()].messages[key as PlainMessage]});
    }
    return result;
}

// Preserve error identity for session acknowledgement. Resolve its message only when displayed.
export function uiError(key:PlainMessage) {
    return Object.defineProperty(Object.assign(new Error(),{messageKey:key}),'message',{configurable:true,get:()=>t(key)});
}

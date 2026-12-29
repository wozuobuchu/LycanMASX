import { dictionary as simplified } from './locales/zh-Hans.ts';
import { dictionary as traditional } from './locales/zh-Hant.ts';
import { dictionary as english } from './locales/en.ts';
import { dictionary as japanese } from './locales/ja.ts';

// String enum with no emitted enum initializer, also usable by Node's type-stripping loader.
export const Language = { Simplified: 'zh-Hans', Traditional: 'zh-Hant', English: 'en', Japanese: 'ja' } as const;
export type Language = typeof Language[keyof typeof Language];
export const languages = Object.values(Language);
export const languageCodes = {
    [Language.Simplified]: 'CHS', [Language.Traditional]: 'CHT',
    [Language.English]: 'EN', [Language.Japanese]: 'JA',
};
export const languageNames = {
    [Language.Simplified]: '简体中文', [Language.Traditional]: '繁體中文',
    [Language.English]: 'English', [Language.Japanese]: '日本語',
};
export const dictionaries = {
    [Language.Simplified]: simplified, [Language.Traditional]: traditional,
    [Language.English]: english, [Language.Japanese]: japanese,
};

export function isLanguage(value: unknown): value is Language {
    return typeof value === 'string' && Object.hasOwn(dictionaries, value);
}

export function browserLanguage(preferences: readonly string[]): Language {
    for (const tag of preferences) {
        try {
            const {language, script, region} = new Intl.Locale(tag);
            if (language === 'en' || language === 'ja') return language;
            if (language !== 'zh') continue;
            if (script === 'Hans') return Language.Simplified;
            if (script === 'Hant' || ['MO','HK','TW'].includes(region ?? '')) return Language.Traditional;
            return Language.Simplified;
        } catch { /* Ignore malformed preferences and try the next entry. */ }
    }
    return Language.Simplified;
}

export type Message = keyof typeof simplified.messages;
type ParametersOf<T extends string> = T extends `${string}{${infer K}}${infer Rest}` ? Exclude<K,''> | ParametersOf<Rest> : never;
type Values<S extends string> = [ParametersOf<S>] extends [never] ? [] : [values:Record<ParametersOf<S>,unknown>];
export type Arguments<K extends Message> = Values<typeof simplified.messages[K]>;

export function makeTranslator<T extends Record<string,string>>(strings:Record<keyof T,string>) {
    return function translate<K extends keyof T>(key:K, ...args:Values<T[K]>):string {
        const values:Record<string,unknown>|undefined = args[0];
        // Only substitute in the template. Player text and tool arguments may contain braces.
        return values ? strings[key].replace(/\{(\w+)\}/g, (_,name:string) => String(values[name])) : strings[key];
    };
}
export function translator(language: Language = Language.Simplified) {
    return makeTranslator<typeof simplified.messages>(dictionaries[language].messages);
}
export type PlainMessage = {[K in Message]: Arguments<K> extends [] ? K : never}[Message];
export type Translate = ReturnType<typeof translator>;
export const defaultText = translator(Language.Simplified);

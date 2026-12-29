import { dictionaries, Language, makeTranslator } from './index.ts';
import { prompts as simplified } from './locales/zh-Hans.ts';
import { prompts as traditional } from './locales/zh-Hant.ts';
import { prompts as english } from './locales/en.ts';
import { prompts as japanese } from './locales/ja.ts';

export const prompts = {
    [Language.Simplified]: simplified, [Language.Traditional]: traditional,
    [Language.English]: english, [Language.Japanese]: japanese,
};

type Strings = typeof dictionaries['zh-Hans']['messages'] & typeof simplified;
const translators = new Map<Language,ReturnType<typeof makeTranslator<Strings>>>();

export function promptTranslator(language: Language = Language.Simplified) {
    let translate = translators.get(language);
    if (!translate) {
        translate = makeTranslator<Strings>({...dictionaries[language].messages,...prompts[language]});
        translators.set(language,translate);
    }
    return translate;
}
export type PromptTranslate = ReturnType<typeof promptTranslator>;

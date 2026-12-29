import { Language } from '../../i18n/index.ts';
import { promptTranslator } from '../../i18n/prompts.ts';

// Increment when the model-facing contract changes, including the order of the deck guide.
export const PROMPT_VERSION = 54;

export function systemPrompt(language:Language = Language.Simplified) {
    const t = promptTranslator(language);
    return t('systemRole') + t('systemRetry') + t('systemTools') + t('systemRecall') + t('systemFeedback') +
        t('systemOrder') + t('systemLanguage') + t('systemPrivacy') + t('systemNotes');
}

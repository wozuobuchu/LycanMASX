import { Language, translator } from '../../i18n/index.ts';

// Increment when the model-facing contract changes, including the order of the deck guide.
export const PROMPT_VERSION = 42;

export function systemPrompt(language:Language) {
    const t = translator(language);
    return t('systemRole') + t('systemRetry') + t('systemTools') + t('systemRecall') +
        t('systemFeedback') + t('systemOrder') + t('systemLanguage') + t('systemPrivacy') + t('systemNotes');
}

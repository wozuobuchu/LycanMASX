export type ReasoningEffort = 'off' | 'low' | 'medium';

export const providers = {
    deepseek: {
        name: 'DeepSeek', model: 'deepseek-flash', endpoint: 'https://api.deepseek.com/chat/completions',
        avatar: 242, efforts: ['off', 'low'], defaultEffort: 'off',
        recoverSpeech: (model: string, effort: ReasoningEffort) => model === 'deepseek-flash' && effort === 'low',
    },
    openai: {
        name: 'OpenAI', model: 'gpt-6-luna', endpoint: 'https://api.openai.com/v1/responses',
        avatar: 240, efforts: ['low', 'medium'], defaultEffort: 'low',
        recoverSpeech: () => false,
    },
} as const;

export type Provider = keyof typeof providers;
export type ModelConfig = { provider: Provider; model: string; apiKey: string; reasoningEffort: ReasoningEffort };
export function validEffort(provider: Provider, effort: ReasoningEffort) {
    return Object.hasOwn(providers, provider) && providers[provider].efforts.some(value => value === effort);
}

export function effortLabel(effort: ReasoningEffort) { return effort === 'off' ? '关' : effort; }

export type ProbeRequest = ModelConfig;
export type ProbeResult = { passed: boolean; detail: string; status?: number };
export type Move = { option: number; targets: number[]; helpers: number[]; choice: string; text: string };
export const MAX_MODEL_REQUEST_MS = 60_000;
export const MIN_SPEECH_RECOVERY_MS = 5_000;
export type DecisionRequest = ModelConfig & { kind: 'decision'; observation: string; optionCount: number; timeoutMs: number;
    speechMode?: 'primary' | 'recovery' };
export type DecisionResult =
    | { ok: true; move: Move; inputTokens?: number; outputTokens?: number }
    | { ok: false; detail: string; reason?: 'timeout' | 'invalid_output'; status?: number; retryAfterMs?: number };

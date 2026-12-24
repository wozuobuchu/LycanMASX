import type { Fields } from '../protocol/messages.ts';

export type ReasoningEffort = 'off' | 'on' | 'low' | 'medium';

export const QWEN_BASE_URL = 'https://maas.qianwenaiapi.com/compatible-mode/v1';
export const XIAOMI_BASE_URL = 'https://api.xiaomimimo.com/v1';

export const providers = {
    deepseek: {
        name: 'DeepSeek', model: 'deepseek-flash', endpoint: 'https://api.deepseek.com/chat/completions',
        avatar: 242, efforts: ['off', 'low'], defaultEffort: 'off',
    },
    openai: {
        name: 'OpenAI', model: 'gpt-6.2-sol', endpoint: 'https://api.openai.com/v1/responses',
        avatar: 240, efforts: ['low', 'medium'], defaultEffort: 'low',
    },
    qwen: {
        name: 'Qwen', model: 'qwen3.8-flash', endpoint: QWEN_BASE_URL + '/chat/completions',
        avatar: 244, efforts: ['off', 'on'], defaultEffort: 'off',
    },
    xiaomi: {
        name: '小米 MiMo', model: 'mimo-v2.6-flash', endpoint: XIAOMI_BASE_URL + '/chat/completions',
        avatar: 246, efforts: ['off', 'on'], defaultEffort: 'off',
    },
} as const;

export type Provider = keyof typeof providers;
export type ModelConfig = { provider: Provider; model: string; apiKey: string; reasoningEffort: ReasoningEffort };
export function validEffort(provider: Provider, effort: ReasoningEffort) {
    return Object.hasOwn(providers, provider) && providers[provider].efforts.some(value => value === effort);
}

export function effortLabel(effort: ReasoningEffort) {
    if (effort === 'off') return '关';
    if (effort === 'on') return '开';
    return effort;
}

export type ProbeRequest = ModelConfig;
export type ProbeResult = { passed: boolean; detail: string; status?: number };
export type ToolCall = {id: string; index: number; batchId?: string; tool: string; args: Fields; invalid?: boolean; error?: string};
export const MAX_MODEL_REQUEST_MS = 60_000;
export type DecisionRequest = ModelConfig & { kind: 'decision'; observation: string; timeoutMs: number };
export type DecisionResult =
    | { ok: true; calls: ToolCall[]; status?: number; inputTokens?: number; outputTokens?: number }
    | { ok: false; detail: string; reason?: 'timeout' | 'invalid_output'; status?: number; retryAfterMs?: number };

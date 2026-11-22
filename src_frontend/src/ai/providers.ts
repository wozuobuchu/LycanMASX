export const providers = {
    deepseek: { name: 'DeepSeek', model: 'deepseek-flash', endpoint: 'https://api.deepseek.com/chat/completions' },
    openai: { name: 'OpenAI', model: 'gpt-6-luna', endpoint: 'https://api.openai.com/v1/responses' },
    anthropic: { name: 'Anthropic', model: '', endpoint: 'https://api.anthropic.com/v1/messages' },
} as const;

export type Provider = keyof typeof providers;
export type ProbeRequest = { provider: Provider; model: string; apiKey: string };
export type ProbeResult = { passed: boolean; detail: string; status?: number };

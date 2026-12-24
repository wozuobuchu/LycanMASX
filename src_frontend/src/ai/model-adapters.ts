import type { generateText } from 'ai';
import { QWEN_BASE_URL, XIAOMI_BASE_URL, type ModelConfig, type Provider } from './providers.ts';

type ModelOptions = Pick<Parameters<typeof generateText>[0], 'model' | 'toolChoice' | 'providerOptions'>;
type Adapter = (config: ModelConfig, send: typeof fetch, toolName: string | undefined) => Promise<ModelOptions>;

export const adapters: Record<Provider, Adapter> = {
    async deepseek({ model, apiKey, reasoningEffort }, send, toolName) {
        const { createDeepSeek } = await import('@ai-sdk/deepseek');
        const thinking = reasoningEffort === 'low';
        return {
            model: createDeepSeek({ apiKey, fetch: send }).chat(model),
            toolChoice: thinking || !toolName ? 'auto' : { type: 'tool', toolName },
            providerOptions: { deepseek: thinking
                ? { thinking: { type: 'enabled' }, reasoningEffort: 'low' }
                : { thinking: { type: 'disabled' } } },
        };
    },
    async openai({ model, apiKey, reasoningEffort }, send, toolName) {
        const { createOpenAI } = await import('@ai-sdk/openai');
        return {
            model: createOpenAI({ apiKey, fetch: send }).responses(model),
            toolChoice: toolName ? { type: 'tool', toolName } : 'required',
            providerOptions: { openai: { store: false, parallelToolCalls: true, reasoningEffort } },
        };
    },
    async qwen({ model, apiKey, reasoningEffort }, send, toolName) {
        const { createAlibaba } = await import('@ai-sdk/alibaba');
        const thinking = reasoningEffort === 'on';
        return {
            model: createAlibaba({ baseURL: QWEN_BASE_URL, apiKey, fetch: send }).chatModel(model),
            // A named tool choice is only available when Qwen thinking is disabled.
            toolChoice: thinking || !toolName ? 'auto' : { type: 'tool', toolName },
            providerOptions: { alibaba: { enableThinking: thinking, parallelToolCalls: true } },
        };
    },
    async xiaomi({ model, apiKey, reasoningEffort }, send) {
        const { createOpenAICompatible } = await import('@ai-sdk/openai-compatible');
        const xiaomi = createOpenAICompatible({ name: 'xiaomi', baseURL: XIAOMI_BASE_URL, apiKey, fetch: send });
        return {
            model: xiaomi.chatModel(model),
            // MiMo only honors automatic tool selection; callTool validates the returned action.
            toolChoice: 'auto',
            providerOptions: { xiaomi: { thinking: { type: reasoningEffort === 'on' ? 'enabled' : 'disabled' } } },
        };
    },
};

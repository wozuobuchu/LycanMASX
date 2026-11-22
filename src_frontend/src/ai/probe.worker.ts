import { generateText, stepCountIs, tool, ToolChoiceViolationError } from 'ai';
import { z } from 'zod';
import { providers, type ProbeRequest, type ProbeResult } from './providers';

async function selectModel({ provider, model, apiKey }: ProbeRequest, send: typeof fetch) {
    const options = { apiKey, fetch: send };
    switch (provider) {
        case 'deepseek': {
            const { createDeepSeek } = await import('@ai-sdk/deepseek');
            return createDeepSeek(options).chat(model);
        }
        case 'openai': {
            const { createOpenAI } = await import('@ai-sdk/openai');
            return createOpenAI(options).responses(model);
        }
        case 'anthropic': {
            const { createAnthropic } = await import('@ai-sdk/anthropic');
            return createAnthropic({
                ...options,
                headers: { 'anthropic-dangerous-direct-browser-access': 'true' },
            })(model);
        }
    }
}

function httpFailure(status: number) {
    if (status === 401 || status === 403) return '认证失败或权限不足';
    if (status === 429) return '限流或额度不足';
    if (status === 402) return '账户余额不足';
    if (status === 404) return '模型或接口不可用';
    if (status === 400 || status === 422) return '模型或请求参数不受支持';
    return '厂商请求失败';
}

async function probe(request: ProbeRequest): Promise<ProbeResult> {
    const expected = 'lycan-ready';
    const endpoint = providers[request.provider].endpoint;
    let sent = false;
    let status: number | undefined;
    const timeout = AbortSignal.timeout(45_000);
    const send: typeof fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (sent || url !== endpoint) throw new Error('Unexpected provider request');
        sent = true;
        const response = await fetch(input, { ...init, redirect: 'error', credentials: 'omit' });
        status = response.status;
        return response;
    };
    try {
        const model = await selectModel(request, send);
        const { toolCalls, toolResults } = await generateText({
            model,
            prompt: 'Call echo exactly once with the value "' + expected + '".',
            tools: {
                echo: tool({
                    description: 'Echo the supplied value locally.',
                    inputSchema: z.strictObject({ value: z.string() }),
                    execute: ({ value }) => Promise.resolve(value),
                }),
            },
            toolChoice: { type: 'tool', toolName: 'echo' },
            stopWhen: stepCountIs(1),
            maxRetries: 0,
            abortSignal: timeout,
            providerOptions: {
                deepseek: { thinking: { type: 'disabled' } },
                openai: { store: false },
            },
        });
        const passed = toolCalls.length === 1 && toolCalls[0].toolName === 'echo'
            && toolResults.length === 1 && toolResults[0].output === expected;
        const detail = passed ? 'echo 工具与参数验证通过' : toolCalls.length ? '工具或回显参数不符' : '未返回工具调用';
        return { passed, detail, status };
    } catch (error) {
        // SDK exceptions can contain headers, request bodies and raw provider output.
        let detail = '工具响应无法解析';
        if (timeout.aborted) detail = '请求超时';
        else if (!sent) detail = '适配器加载或请求准备失败';
        else if (status === undefined) detail = '网络或跨域失败';
        else if (status >= 400) detail = httpFailure(status);
        else if (ToolChoiceViolationError.isInstance(error)) detail = '未返回工具调用或工具名不符';
        return { passed: false, detail, status };
    }
}

self.onmessage = async (event: MessageEvent<ProbeRequest>) => {
    self.postMessage(await probe(event.data));
};

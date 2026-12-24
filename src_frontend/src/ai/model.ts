import { generateText, tool, ToolChoiceViolationError } from 'ai';
import { z } from 'zod';
import { adapters } from './model-adapters.ts';
import { SYSTEM_PROMPT } from './prompt/system.ts';
import { parseToolInput, toolDefinitions, type Definition } from './tool-input.ts';
import { MAX_MODEL_REQUEST_MS, providers, validEffort, type DecisionRequest, type DecisionResult, type ModelConfig, type ProbeResult } from './providers.ts';

type Failure = Extract<DecisionResult, { ok: false }>;
type Task = {definitions: Map<string,Definition>; system: string; prompt: string; timeout: number};

function httpFailure(status: number) {
    if (status === 401 || status === 403) return '认证失败或权限不足';
    if (status === 429) return '限流或额度不足';
    if (status === 402) return '账户余额不足';
    if (status === 404) return '模型或接口不可用';
    if (status === 400 || status === 422) return '模型或请求参数不受支持';
    return '厂商请求失败';
}

async function callTool(config: ModelConfig, task: Task, authorize?: () => Promise<void>): Promise<DecisionResult> {
    if (!validEffort(config.provider, config.reasoningEffort)) return { ok: false, detail: '厂商配置无效' };
    const endpoint = providers[config.provider].endpoint;
    const timeout = AbortSignal.timeout(task.timeout);
    let sent = false;
    let status: number | undefined;
    let retryAfterMs: number | undefined;
    const send: typeof fetch = async (input, init) => {
        const url = input instanceof Request ? input.url : String(input);
        if (sent || url !== endpoint) throw new Error('Unexpected provider request');
        await authorize?.();
        sent = true;
        const response = await fetch(input, { ...init, redirect: 'error', credentials: 'omit' });
        status = response.status;
        const delay = response.headers.get('Retry-After');
        if (delay && status === 429) {
            const ms = /^\d+$/.test(delay) ? Number(delay) * 1000 : Date.parse(delay) - Date.now();
            if (Number.isFinite(ms)) retryAfterMs = Math.max(0, ms);
        }
        return response;
    };
    try {
        const probe = task.definitions.size === 1 && task.definitions.has('echo');
        const options = await adapters[config.provider](config, send, probe ? 'echo' : undefined);
        const result = await generateText({
            ...options, system: task.system, prompt: task.prompt,
            tools: Object.fromEntries([...task.definitions].map(([name,d]) => [name,tool({description:d.description, inputSchema:d.schema})])),
            maxRetries: 0, abortSignal: timeout,
        });
        if (!result.toolCalls.length)
            return {ok:false, status, reason:'invalid_output', detail:'未返回工具调用'};
        const calls = result.toolCalls.map((call,index) => {
            const def = task.definitions.get(call.toolName);
            const base = {id:call.toolCallId, index, tool:call.toolName};
            if (!def) return {...base, args:{}, invalid:true, error:'未提供此工具'};
            return {...base, ...parseToolInput(def,call.input,call.invalid)};
        });
        return {ok:true, status, calls, inputTokens:result.usage.inputTokens, outputTokens:result.usage.outputTokens};
    } catch (error) {
        // SDK exceptions may include credentials, response bodies and private game observations.
        let detail = '工具响应无法解析';
        let reason: Failure['reason'];
        if (status !== undefined && status >= 400) detail = httpFailure(status);
        else if (timeout.aborted) { detail = '请求超时'; reason = 'timeout'; }
        else if (!sent) detail = '适配器加载或请求准备失败';
        else if (status === undefined) detail = '网络或跨域失败';
        else {
            reason = 'invalid_output';
            if (ToolChoiceViolationError.isInstance(error)) detail = task.definitions.has('echo') ? '未返回工具调用或工具名不符' : '未返回工具调用';
        }
        return { ok: false, status, retryAfterMs, reason, detail };
    }
}

export async function probe(config: ModelConfig): Promise<ProbeResult> {
    const result = await callTool(config, {
        definitions: new Map([['echo',{description:'Echo the requested value.', fields:['value'], schema:z.looseObject({value:z.string()})}]]), system: 'Call echo exactly once.', prompt: 'Use the value "lycan-ready".',
        timeout: MAX_MODEL_REQUEST_MS,
    });
    if (!result.ok) return { passed: false, detail: result.detail, status: result.status };
    const [call] = result.calls;
    const passed = result.calls.length === 1 && !call.invalid && call.tool === 'echo' && call.args.value === 'lycan-ready';
    return { passed, detail: passed ? 'echo 工具与参数验证通过' : '工具或回显参数不符', status: result.status };
}

export async function decide(request: DecisionRequest, authorize?: () => Promise<void>): Promise<DecisionResult> {
    if (!Number.isFinite(request.timeoutMs) || request.timeoutMs < 1) return {ok:false, detail:'行动窗口已结束'};
    let definitions: Map<string,Definition>;
    try {
        definitions = toolDefinitions(request.observation);
    } catch { return {ok:false, detail:'决策输入无效'}; }
    if (!definitions.size) return {ok:false, detail:'本窗没有可用工具'};
    return callTool(request, {
        definitions, timeout:Math.min(MAX_MODEL_REQUEST_MS, Math.floor(request.timeoutMs)),
        system:SYSTEM_PROMPT,
        prompt:request.observation,
    }, authorize);
}

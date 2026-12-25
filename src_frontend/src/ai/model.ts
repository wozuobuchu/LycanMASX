import { translator, type PlainMessage } from '../i18n/index.ts';
import { generateText, tool, ToolChoiceViolationError } from 'ai';
import { z } from 'zod';
import { adapters } from './model-adapters.ts';
import { systemPrompt } from './prompt/system.ts';
import { parseToolInput, toolDefinitions, type Definition } from './tool-input.ts';
import { MAX_MODEL_REQUEST_MS, providers, validEffort, type DecisionRequest, type DecisionResult, type ModelConfig, type ProbeResult } from './providers.ts';

type Failure = Extract<DecisionResult, { ok: false }>;
type Task = {definitions: Map<string,Definition>; system: string; prompt: string; timeout: number};

function httpFailure(status:number):PlainMessage {
    if (status === 401 || status === 403) return 'authenticationOrPermissionDenied';
    if (status === 429) return 'rateLimitOrQuotaExceeded';
    if (status === 402) return 'insufficientBalance';
    if (status === 404) return 'modelOrEndpointUnavailable';
    if (status === 400 || status === 422) return 'unsupportedModelOrParameters';
    return 'providerRequestFailed';
}

async function callTool(config: ModelConfig, task: Task, authorize?: () => Promise<void>): Promise<DecisionResult & {message?:PlainMessage}> {
    const t = translator(config.language);
    if (!validEffort(config.provider, config.reasoningEffort)) return { ok: false, message:'invalidProviderSettings',detail:t('invalidProviderSettings') };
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
            return {ok:false, status, reason:'invalid_output', message:'noToolCallReturned',detail:t('noToolCallReturned')};
        const calls = result.toolCalls.map((call,index) => {
            const def = task.definitions.get(call.toolName);
            const base = {id:call.toolCallId, index, tool:call.toolName};
            if (!def) return {...base, args:{}, invalid:true, error:t('toolNotOffered')};
            return {...base, ...parseToolInput(def,call.input,call.invalid,t)};
        });
        return {ok:true, status, calls, inputTokens:result.usage.inputTokens, outputTokens:result.usage.outputTokens};
    } catch (error) {
        // SDK exceptions may include credentials, response bodies and private game observations.
        let message:PlainMessage = 'cannotParseToolResponse';
        let reason: Failure['reason'];
        if (status !== undefined && status >= 400) message = httpFailure(status);
        else if (timeout.aborted) { message = 'requestTimedOut'; reason = 'timeout'; }
        else if (!sent) message = 'adapterOrRequestSetupFailed';
        else if (status === undefined) message = 'networkOrCORSError';
        else {
            reason = 'invalid_output';
            if (ToolChoiceViolationError.isInstance(error)) message = task.definitions.has('echo') ? 'missingOrWrongToolCall' : 'noToolCallReturned';
        }
        return { ok: false, status, retryAfterMs, reason, message, detail:t(message) };
    }
}

export async function probe(config: ModelConfig): Promise<ProbeResult> {
    const t = translator(config.language);
    const result = await callTool(config, {
        definitions: new Map([['echo',{description:t('echoDescription'), fields:['value'], schema:z.looseObject({value:z.string()})}]]),
        system:t('echoSystem'), prompt:t('echoValue'),
        timeout: MAX_MODEL_REQUEST_MS,
    });
    if (!result.ok) return { passed:false, message:result.message ?? 'providerRequestFailed', detail:result.detail, status: result.status };
    const [call] = result.calls;
    const passed = result.calls.length === 1 && !call.invalid && call.tool === 'echo' && call.args.value === 'lycan-ready';
    const message=passed ? 'echoAndArgumentsVerified' : 'toolOrEchoMismatch';
    return {passed,message,detail:t(message),status:result.status};
}

export async function decide(request: DecisionRequest, authorize?: () => Promise<void>): Promise<DecisionResult> {
    const t = translator(request.language);
    if (!Number.isFinite(request.timeoutMs) || request.timeoutMs < 1) return {ok:false, detail:t('windowClosed')};
    let definitions: Map<string,Definition>;
    try {
        definitions = toolDefinitions(request.observation,request.language);
    } catch { return {ok:false, detail:t('invalidDecisionInput')}; }
    if (!definitions.size) return {ok:false, detail:t('noAvailableTools')};
    return callTool(request, {
        definitions, timeout:Math.min(MAX_MODEL_REQUEST_MS, Math.floor(request.timeoutMs)),
        system:systemPrompt(request.language),
        prompt:request.observation,
    }, authorize);
}

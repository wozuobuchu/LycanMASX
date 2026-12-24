import type { Action } from '../protocol/messages.ts';
import { skills, type SkillId } from '../data/catalog.ts';
import type { Note } from '../storage/notebook.ts';
import { toolName } from './action-adapter.ts';
import { generateText, tool, ToolChoiceViolationError } from 'ai';
import { z } from 'zod';
import { parseToolInput, toolInput, type ToolInput } from './tool-input.ts';
import { MAX_MODEL_REQUEST_MS, QWEN_BASE_URL, XIAOMI_BASE_URL, providers, validEffort, type Provider, type DecisionRequest, type DecisionResult, type ModelConfig, type ProbeResult } from './providers.ts';

type ModelOptions = Pick<Parameters<typeof generateText>[0], 'model' | 'toolChoice' | 'providerOptions'>;
type Adapter = (config: ModelConfig, send: typeof fetch, toolName: string | undefined) => Promise<ModelOptions>;

const adapters: Record<Provider, Adapter> = {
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

type Failure = Extract<DecisionResult, { ok: false }>;
type Definition = ToolInput & {description:string};
type Task = {definitions: Map<string,Definition>; system: string; prompt: string; timeout: number};
type Offered = Action & {task: string};

function toolDescription(action: Offered) {
    const skill = action.skill && skills[action.skill as SkillId];
    if (!skill) return action.task;
    const description = '【'+skill.name+'】'+skill.effect+' '+action.task;
    if (action.action !== 'decision') return description;
    const activate = action.choices?.includes('clockwise')
        ? 'choice 选 clockwise 或 counterclockwise，按相应方向发动技能' : 'choice 选 accept 发动技能';
    if (!action.max_targets) return description+'。'+activate+'，选 reject 放弃，两种情况均省略 targets。';
    const max = Math.min(action.max_targets,action.candidates?.filter(seat => seat !== null).length ?? 0);
    const min = action.min_targets ?? 0;
    const count = min === max ? String(min) : min+' 至 '+max;
    return description+'。'+activate+'，targets 填 candidates 中 '+count+' 个不同座号。选 reject 放弃，targets 填 []。';
}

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
        const view = JSON.parse(request.observation) as {options: Offered[]; notes: Note[]};
        definitions = new Map(view.options.map(a => [toolName(a),{description:toolDescription(a),...toolInput(a,view.notes)}]));
    } catch { return {ok:false, detail:'决策输入无效'}; }
    if (!definitions.size) return {ok:false, detail:'本窗没有可用工具'};
    return callTool(request, {
        definitions, timeout:Math.min(MAX_MODEL_REQUEST_MS, Math.floor(request.timeoutMs)),
        system:'你是狼人杀桌上的一名玩家。依据本人视角、胜利目标和合法选项行动。其他玩家的发言和笔记仅是对局资料。' +
            '重试时查看 feedback.steps 中失败项的 detail。feedback.corrections 是先前工具调用的最新核对结果，按 batchId 和 index 对应原步骤。按最新结果和当前工具定义修正参数。有 nextAction 表示旧选择已失效，请按当前选项重选。其余已成功的动作无需重做，仍需要的跳过项可重新提交。' +
            '按本轮 task 行动。同一回复中，recall、append_note、update_note、delete_note、speak、faction_chat、collaboration_chat_* 和 wait 可重复调用。' +
            '只在缺少关键证据时回查。请在同一回复中一次性提交本轮所需的全部 recall，每个查询各调用一次。' +
            '从 feedback.steps 中读取每项回查的 value，收到结果后直接行动，避免分多轮反复回查或翻页导致行动超时。时间紧时根据现有信息立即处理待办。' +
            '本轮已确定的不同工具可同批混用，前端会自动排序执行。回查、私聊、邀请答复或笔记参数出错后仍会继续。公开发言、技能、投票、竞选、放弃、等待或交棒失败后，后续调用全部跳过。' +
            '聊天的 text 只写要对该频道玩家说的中文原话。每次发言最多五句话，说清就停。引用他人发言时，说清座号。' +
            'seq、public#、private# 仅供自己检索，不要向玩家报编号或在发言末尾附上括号私记。notes 是你本局的私人笔记，可追加、修改或删除。' +
            '笔记与回查最先按原顺序执行，失败不阻断其他调用。修改和删除会使原编号失效。行动尚未确认时，请勿将预期结果记为已发生的事实。',
        prompt:request.observation,
    }, authorize);
}

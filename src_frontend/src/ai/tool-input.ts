import { z } from 'zod';
import { chatText } from '../protocol/actions.ts';
import { object, type Action, type Fields } from '../protocol/messages.ts';
import { MAX_NOTE_POINTS, type Note } from '../storage/notebook.ts';
import { skills, type SkillId } from '../data/catalog.ts';
import { toolName } from './action-adapter.ts';

type ToolInput = {schema:z.ZodType<Fields>; fields:string[]};
export type Definition = ToolInput & {description:string};
type Offered = Action & {task: string};

function toolDescription(action: Offered, targets?: SeatRange) {
    const skill = action.skill && skills[action.skill as SkillId];
    if (!skill) return action.task;
    const description = '【'+skill.name+'】'+skill.effect+' '+action.task;
    if (action.action !== 'decision') return description;
    const activate = action.choices?.includes('clockwise')
        ? 'choice 选 clockwise 或 counterclockwise，按相应方向发动技能' : 'choice 选 accept 发动技能';
    if (!targets) return description+'。'+activate+'，选 reject 放弃，两种情况均省略 targets。';
    return description+'。'+activate+'，targets 填 candidates 中 '+targetCount(targets.min,targets.limit)+' 个不同座号。选 reject 放弃，targets 填 []。';
}

export function toolDefinitions(observation: string) {
    const view = JSON.parse(observation) as {options: Offered[]; notes: Note[]};
    return new Map(view.options.map(a => {
        const targets = targetRange(a);
        return [toolName(a), {description:toolDescription(a,targets),...toolInput(a,view.notes,targets)}];
    }));
}

type Literal = number | string | boolean | null;

function oneOf(values: Literal[] = [], options = values) {
    if (!values.length) return z.never({error:'当前没有可选值，请重新查看可用工具'});
    return z.literal(values,{error:issue => {
        const rule = '应填写 '+JSON.stringify(options)+' 中的一个值';
        const literal = options.find(value => typeof value !== 'string' && String(value) === issue.input);
        return literal === undefined ? rule : rule+'，可直接写 '+JSON.stringify(literal)+'（不用引号）';
    }});
}

function seatRange(candidates: (number | null)[] = [], min = 0, max = 0) {
    const valid = candidates.filter(seat => seat !== null);
    const limit = Math.min(max,valid.length);
    return {valid,min,limit};
}

function targetCount(min:number, limit:number) {
    return min === limit ? String(min) : min+' 至 '+limit;
}
type SeatRange = ReturnType<typeof seatRange>;

function targetRange(a:Action) {
    return a.max_targets ? seatRange(a.candidates,a.min_targets,a.max_targets) : undefined;
}

function seats(range:SeatRange, mayReject = false) {
    const {valid,limit} = range;
    const min = mayReject ? 0 : range.min;
    const rule = '应填写包含 '+targetCount(min,limit)+' 个不同座号的数组，可选座号为 '+JSON.stringify(valid);
    return z.array(valid.length ? oneOf(valid) : z.int({error:'应填写整数座号'}),{error:rule})
        .min(min,rule).max(limit,rule).refine(values => new Set(values).size === values.length,'数组中的座号不能重复');
}

export function toolInput(a: Action, notes: Note[] = [], targets = targetRange(a)): ToolInput {
    const shape: Record<string,z.ZodType> = {};
    switch (a.action) {
        case 'game_chat': {
            const rule = '应填写非空聊天字符串，最多 500 个 Unicode 码点和 2048 字节，不含禁用的控制字符';
            shape.text = z.string({error:rule}).refine(text => chatText(text),rule);
            break;
        }
        case 'sheriff_candidacy': shape.standing = oneOf(a.standing); break;
        case 'vote': {
            const candidates = a.candidates ?? [];
            const valid = candidates.filter(seat => seat !== null);
            shape.target = candidates.includes(null) && valid.length ? oneOf(valid,candidates).nullable() : oneOf(candidates);
            break;
        }
        case 'decision': case 'use_skill':
            if (a.choices) shape.choice = oneOf(a.choices);
            if (targets) shape.targets = seats(targets,a.choices?.includes('reject'));
            if (a.helper_count) shape.helpers = seats(seatRange(a.helpers,a.helper_count,a.helper_count));
            if (a.selected_skills) shape.selected_skill = oneOf(a.selected_skills);
            break;
        case 'recall': shape.query = z.string({error:'应填写查询字符串'}); break;
        case 'delete_note': case 'update_note': case 'append_note': {
            if (a.action !== 'append_note') shape.note_id = oneOf(notes.map(note => note.id));
            if (a.action === 'delete_note') break;
            const rule = '应填写非空笔记正文，最多 '+MAX_NOTE_POINTS+' 个 Unicode 码点';
            shape.text = z.string({error:rule}).describe(rule)
                .refine(text => !!text.trim() && Array.from(text.trim()).length <= MAX_NOTE_POINTS,rule);
            break;
        }
    }
    const schema = z.looseObject(shape).superRefine((args,ctx) => {
        if (a.action !== 'decision') return;
        const count = a.max_targets && Array.isArray(args.targets) ? args.targets.length : 0;
        const rejected = a.choices !== undefined && args.choice === 'reject';
        if (rejected && count !== 0)
            ctx.addIssue({code:'custom',path:['targets'],message:'choice 为 "reject" 时应填写空数组 []'});
        if (!rejected && count < (a.min_targets ?? 0))
            ctx.addIssue({code:'custom',path:['targets'],message:'接受邀请时至少选择 '+a.min_targets+' 个座号，可选座号为 '+JSON.stringify(a.candidates)});
    });
    return {schema,fields:Object.keys(shape)};
}

function preview(value: unknown, known: boolean): string {
    if (typeof value === 'string') {
        // Unknown free-form fields are not part of the action and may contain private provider data.
        if (!known && !/^(?:-?\d{1,16}|true|false|null)$/.test(value)) return '字符串（'+Array.from(value).length+' 个码点）';
        const points = Array.from(value);
        return JSON.stringify(points.slice(0,64).join(''))+(points.length > 64 ? '…（共 '+points.length+' 个码点）' : '');
    }
    if (Array.isArray(value)) return '数组（'+value.length+' 项）';
    if (object(value)) return 'JSON 对象';
    return JSON.stringify(value) ?? '未提供';
}

function received(value: unknown, known = true) {
    if (value === undefined) return '未提供';
    if (Array.isArray(value)) {
        const items = value.slice(0,8).map(item => preview(item,known));
        return '收到 ['+items.join(',')+(value.length > items.length ? ',…' : '')+']';
    }
    return '收到 '+preview(value,known);
}

/** Keep each validation issue tied to the argument and constraints of this tool offer. */
export function parseToolInput(def: ToolInput, input: unknown, invalid = false): {args:Fields; invalid?:true; error?:string} {
    const parsed = def.schema.safeParse(input);
    const args = object(input) ? Object.fromEntries(Object.entries(input).filter(([key]) => def.fields.includes(key))) : {};
    if (parsed.success && !invalid) return {args};
    const format = def.fields.length ? '应提交 JSON 对象，字段为 '+def.fields.join('、') : '应提交空对象 {}';
    if (!object(input) || parsed.success) return {args,invalid:true,error:'工具参数未能解析为有效调用，'+received(input,false)+'，'+format};
    const details: string[] = [];
    const itemCounts = new Map<string,number>();
    for (const issue of parsed.error.issues) {
        const [field,index] = issue.path;
        if (typeof field !== 'string') details.push(format);
        else {
            const value = input[field];
            const item = typeof index === 'number' && Array.isArray(value);
            if (item) {
                const count = itemCounts.get(field) ?? 0;
                itemCounts.set(field,count+1);
                if (count === 8) details.push(field+' 还有其他不合法的数组项');
                if (count >= 8) continue;
            }
            const path = item ? field+'['+index+']' : field;
            details.push(path+' '+received(item ? value[index] : value)+'，'+issue.message);
        }
    }
    return {args,invalid:true,error:details.join('。')};
}

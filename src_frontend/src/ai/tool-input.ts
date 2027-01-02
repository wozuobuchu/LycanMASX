import { translator, defaultText, Language, type Translate } from '../i18n/index.ts';
import { z } from 'zod';
import { chatText } from '../protocol/actions.ts';
import { object, type Action, type Fields } from '../protocol/messages.ts';
import { MAX_NOTE_POINTS, type Note } from '../storage/notebook.ts';
import { catalogFor, type SkillId } from '../data/catalog.ts';
import { toolName } from './action-adapter.ts';
import { periodPattern, recallChannels } from './context/recall.ts';
import { modelInput, type OfferedAction } from './prompt/options.ts';
import { directions } from './speech-direction.ts';

type ToolInput = {schema:z.ZodType<Fields>; fields:string[]};
export type Definition = ToolInput & {description:string};

function toolDescription(action: OfferedAction, skills:ReturnType<typeof catalogFor>['skills'], t:Translate,
    shared:Map<string,string>, targets?:SeatRange) {
    const skill = action.skill && skills[action.skill as SkillId];
    let description = action.task;
    if (skill && action.skill) {
        // Only share the static rule. Each instance has its own target set and execution rights.
        const prior = shared.get(action.skill);
        const rule = prior ? t('sameSkillEffect',{tool:prior}) : '【'+skill.name+'】'+skill.effect;
        if (!prior) shared.set(action.skill,toolName(action));
        description = rule+' '+description;
    }
    if (action.action !== 'decision' || !action.choices?.includes('reject')) return description;
    if (action.choices.length === 1) return description+' (choice="reject")';
    const activate = action.choices.includes('clockwise')
        ? t('setChoiceToClockwiseOr') : t('setChoiceToAcceptTo');
    if (!targets) return t('orRejectToDeclineOmit', {description, activate});
    return t('withDistinctCandidateSeatsIn', {description, activate, count:targetCount(t,targets.min,targets.limit)});
}

/** Derive the vendor prompt and validators together from the recorded, seat-scoped offers. */
export function decisionPrompt(observation: string, language:Language = Language.Simplified) {
    const view = JSON.parse(observation) as {options: OfferedAction[]; notes: Note[]};
    const t = translator(language);
    const {skills} = catalogFor(language);
    const shared = new Map<string,string>();
    const definitions = new Map<string,Definition>();
    for (const a of view.options) {
        const targets = targetRange(a);
        const description = toolDescription(a,skills,t,shared,targets);
        definitions.set(toolName(a), {description,...toolInput(a,view.notes,targets,t)});
    }
    return {definitions,prompt:modelInput(view)};
}

type Literal = number | string | boolean | null;

function oneOf(t:Translate, values: Literal[] = [], options = values) {
    if (!values.length) return z.never({error:t('noValidChoicesRefreshTools')});
    return z.literal(values,{error:issue => {
        const rule = t('chooseOneOf', {choices:JSON.stringify(options)});
        const literal = options.find(value => typeof value !== 'string' && String(value) === issue.input);
        return literal === undefined ? rule : t('youMayWriteWithoutQuotes', {rule, value:JSON.stringify(literal)});
    }});
}

function seatRange(candidates: (number | null)[] = [], min = 0, max = 0) {
    const valid = candidates.filter(seat => seat !== null);
    const limit = Math.min(max,valid.length);
    return {valid,min,limit};
}

function targetCount(t:Translate, min:number, limit:number) {
    return min === limit ? String(min) : t('to', {min, max:limit});
}
type SeatRange = ReturnType<typeof seatRange>;

function targetRange(a:Action) {
    return a.max_targets ? seatRange(a.candidates,a.min_targets,a.max_targets) : undefined;
}

function seats(t:Translate, range:SeatRange, mayReject = false) {
    const {valid,limit} = range;
    const min = mayReject ? 0 : range.min;
    const rule = t('expectedDistinctSeatsAsAn', {count:targetCount(t,min,limit), seats:JSON.stringify(valid)});
    return z.array(valid.length ? oneOf(t,valid) : z.int({error:t('expectedIntegerSeat')}),{error:rule})
        .min(min,rule).max(limit,rule).refine(values => new Set(values).size === values.length,t('duplicateSeatInArray'));
}

export function toolInput(a: Action, notes: Note[] = [], targets = targetRange(a), t = defaultText): ToolInput {
    const shape: Record<string,z.ZodType> = {};
    switch (a.action) {
        case 'game_chat': {
            const rule = t('useNonemptyChatTextWithout');
            shape.text = z.string({error:rule}).refine(text => chatText(text),rule);
            break;
        }
        case 'set_speech_direction': shape.direction = oneOf(t,[...directions]); break;
        case 'sheriff_candidacy': shape.standing = oneOf(t,a.standing); break;
        case 'vote': {
            const candidates = a.candidates ?? [];
            const valid = candidates.filter(seat => seat !== null);
            shape.target = candidates.includes(null) && valid.length ? oneOf(t,valid,candidates).nullable() : oneOf(t,candidates);
            break;
        }
        case 'decision': case 'use_skill':
            if (a.choices) shape.choice = oneOf(t,a.choices);
            if (targets) shape.targets = seats(t,targets,a.choices?.includes('reject'));
            if (a.helper_count) shape.helpers = seats(t,seatRange(a.helpers,a.helper_count,a.helper_count));
            if (a.selected_skills) shape.selected_skill = oneOf(t,a.selected_skills);
            break;
        case 'recall':
            shape.query = z.string({error:t('expectedQueryString')}).optional();
            shape.period = z.string({error:t('recallPeriodFormat')}).regex(periodPattern,t('recallPeriodFormat')).optional();
            shape.speaker = z.int({error:t('expectedIntegerSeat')}).nonnegative(t('expectedIntegerSeat')).optional();
            shape.channel = z.enum(recallChannels,{error:t('recallChannelFormat')}).optional();
            break;
        case 'delete_note': case 'update_note': case 'append_note': {
            if (a.action !== 'append_note') shape.note_id = oneOf(t,notes.map(note => note.id));
            if (a.action === 'delete_note') break;
            const rule = t('nonemptyNoteUpToUnicode', {count:MAX_NOTE_POINTS});
            shape.text = z.string({error:rule}).describe(rule)
                .refine(text => !!text.trim() && Array.from(text.trim()).length <= MAX_NOTE_POINTS,rule);
            break;
        }
    }
    const schema = z.looseObject(shape).superRefine((args,ctx) => {
        if (a.action === 'recall' && !(typeof args.query === 'string' && args.query.trim()) &&
            args.period === undefined && args.speaker === undefined && args.channel === undefined)
            ctx.addIssue({code:'custom',path:['query'],message:t('recallFiltersRequired')});
        if (a.action !== 'decision') return;
        const count = a.max_targets && Array.isArray(args.targets) ? args.targets.length : 0;
        const rejected = a.choices !== undefined && args.choice === 'reject';
        if (rejected && count !== 0)
            ctx.addIssue({code:'custom',path:['targets'],message:t('useWithChoiceReject')});
        if (!rejected && count < (a.min_targets ?? 0))
            ctx.addIssue({code:'custom',path:['targets'],message:t('acceptRequiresAtLeastSeats', {min:a.min_targets, seats:JSON.stringify(a.candidates)})});
    });
    return {schema,fields:Object.keys(shape)};
}

function preview(t:Translate, value: unknown, known: boolean): string {
    if (typeof value === 'string') {
        // Unknown free-form fields are not part of the action and may contain private provider data.
        if (!known && !/^(?:-?\d{1,16}|true|false|null)$/.test(value)) return t('stringCodePoints', {count:Array.from(value).length});
        const points = Array.from(value);
        return JSON.stringify(points.slice(0,64).join(''))+(points.length > 64 ? t('codePointsTotal', {count:points.length}) : '');
    }
    if (Array.isArray(value)) return t('arrayItems', {count:value.length});
    if (object(value)) return t('jsonObject');
    return JSON.stringify(value) ?? t('missing');
}

function received(t:Translate, value: unknown, known = true) {
    if (value === undefined) return t('missing');
    if (Array.isArray(value)) {
        const items = value.slice(0,8).map(item => preview(t,item,known));
        return t('received', {items:items.join(','), more:value.length > items.length ? ',…' : ''});
    }
    return t('receivedValue', {value:preview(t,value,known)});
}

/** Keep each validation issue tied to the argument and constraints of this tool offer. */
export function parseToolInput(def: ToolInput, input: unknown, invalid = false, t = defaultText): {args:Fields; invalid?:true; error?:string} {
    const parsed = def.schema.safeParse(input);
    const args = object(input) ? Object.fromEntries(Object.entries(input).filter(([key]) => def.fields.includes(key))) : {};
    if (parsed.success && !invalid) return {args};
    const format = def.fields.length ? t('expectedAJSONObjectWith', {fields:def.fields.join(t('listSeparator'))}) : t('expectedEmptyObject');
    if (!object(input) || parsed.success) return {args,invalid:true,error:t('argumentFailure', {expected:received(t,input,false), received:format})};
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
                if (count === 8) details.push(t('hasMoreInvalidElements', {field}));
                if (count >= 8) continue;
            }
            const path = item ? field+'['+index+']' : field;
            details.push(path+' '+received(t,item ? value[index] : value)+t('clauseSeparator')+issue.message);
        }
    }
    return {args,invalid:true,error:details.join(t('sentenceSeparator'))};
}

// Build input only. The browser gets the same dictionaries for the guide, table and AI.
import { dictionaries, Language } from '../src/i18n/index.ts';
import { prompts } from '../src/i18n/prompts.ts';
const { roleText, skillText, presetNames, badgeExplosion, messages } = dictionaries[Language.Simplified];

function validateTranslations(rules) {
    const slots = value => (value.match(/\{\w+\}/g) ?? []).sort().join();
    for (const [language, text] of Object.entries(dictionaries)) {
        for (const [reference, translated] of [[messages,text.messages],[prompts[Language.Simplified],prompts[language]]]) {
            for (const [key, original] of Object.entries(reference)) {
                const value = translated[key];
                if (!value?.trim() || slots(value) !== slots(original)) throw new Error('Invalid translation ' + language + '/' + key);
            }
            if (Object.keys(translated).length !== Object.keys(reference).length)
                throw new Error('Unexpected translation count for ' + language);
        }
        if (Object.keys(prompts[language]).some(key=>Object.hasOwn(text.messages,key)))
            throw new Error('Duplicate prompt key for ' + language);
        if (text.avatarNames.length !== 30) throw new Error('Unexpected avatar count for ' + language);
        const badge=text.badgeExplosion;
        if ([...text.avatarNames,badge.name,badge.modes.single,badge.modes.double,badge.single,badge.double,badge.carry]
            .some(value=>!value?.trim())) throw new Error('Missing avatar or badge text for '+language);
        for (const [section, data, fields] of [
            ['roles',text.roleText,['name','brief','summary','play']], ['skills',text.skillText,['name','brief','effect']], ['presets',text.presetNames,[]],
        ]) {
            for (const id of enumKeys(section,rules[section],data)) {
                if (fields.length ? fields.some(field=>!data[id][field]?.trim()) : !data[id]?.trim())
                    throw new Error('Missing ' + language + '/' + id);
            }
        }
    }
}

const factions = { 1: '好人', 2: '狼人', 3: '咒狐' };
const groups = { villager: '平民', deity: '神职', werewolf: '狼人', independent: '独立' };
const nights = {
    guard: '保护', wolves: '团队狼刀', seer: '查验', witch: '药剂', fear: '封锁', devour: '吞噬',
    exchange: '换位', redirect: '反射', modifiers: '增幅／削弱', idol: '崇拜', copy: '模仿', grant: '授予',
    transfer: '狼王爪转移', dream: '摄梦', bindings: '绑定', extra_attack: '额外袭击', hunt: '狩猎', mist: '迷雾', conversion: '转化',
};
const passive = {
    night_start: '入夜', dawn: '黎明', before_elimination: '实际出局前', investigated_or_poisoned: '受到查验或毒药',
    exile_report: '入夜查上次放逐', self_destruction: '自爆生效',
};
const decisions = { death_skill: '死亡技能', before_exile: '放逐前', after_vote: '投票后', alchemy: '炼金救援' };
const speeches = { sheriff_speech: '警上', day_speech: '普通', tie_speech: 'PK' };

function timing({ trigger, night, windows }) {
    if (night === undefined && windows === undefined && Object.hasOwn(passive, trigger))
        return { kinds: ['passive'], when: passive[trigger], trigger: '自动触发' };
    const invalid = () => new Error('Unknown skill window ' + JSON.stringify({ trigger, night, windows }));
    if (trigger !== 'active') throw invalid();
    const kinds = [], when = [];
    if (night !== undefined) {
        if (!Object.hasOwn(nights, night)) throw invalid();
        kinds.push('night');
        when.push(nights[night]);
    }
    if (windows !== undefined) {
        if (!Array.isArray(windows) || !windows.length || new Set(windows).size !== windows.length) throw invalid();
        const speech = windows.filter(id => Object.hasOwn(speeches, id));
        const decision = windows.filter(id => Object.hasOwn(decisions, id));
        if (speech.length + decision.length !== windows.length) throw invalid();
        if (speech.length) {
            kinds.push('speech');
            when.push(speech.map(id => speeches[id]).join('／') + ' 发言');
        }
        if (decision.length) {
            kinds.push('decision');
            when.push(...decision.map(id => decisions[id] + ' `' + id + '`'));
        }
    }
    if (!kinds.length) throw invalid();
    return { kinds, when: when.join('、'), trigger: kinds[0] === 'decision' ? '决策响应' : '主动技能' };
}

// Validate once at build time. The text files supply wording only.
function enumKeys(section, rules, labels) {
    for (const key of Object.keys(rules)) {
        if (!Object.hasOwn(labels, key)) throw new Error('Missing ' + section + ' text for ' + key);
    }
    for (const key of Object.keys(labels)) {
        if (!Object.hasOwn(rules, key)) throw new Error('Unknown ' + section + ' key ' + key);
    }
    const keys = Object.keys(rules).sort((a,b) => rules[a].enumId - rules[b].enumId);
    for (const [index, key] of keys.entries()) {
        if (rules[key].enumId !== index + 1) throw new Error('Invalid ' + section + ' enumId for ' + key);
    }
    return keys;
}

function symbols(svg) {
    const tags = svg.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<symbol(?=\s)[^>]*?\sid\s*=\s*(["'])([^"']+)\1/g);
    return new Set(Array.from(tags, match => match[2]));
}

export function makeCatalog(rules, cards, glyphs, text) {
    if (!text) {
        validateTranslations(rules);
        text = {roleText, skillText, presetNames};
    }
    const roleKeys = enumKeys('role', rules.roles, text.roleText);
    const skillKeys = enumKeys('skill', rules.skills, text.skillText);
    const templateKeys = enumKeys('preset', rules.presets, text.presetNames);
    const emblems = symbols(cards);
    const icons = symbols(glyphs);
    const roles = {}, skills = {}, templates = {}, times = {};
    const passiveSkills = [], speechSkills = [], randomTargetSkills = [], skillGlyphs = [];
    for (const id of skillKeys) {
        const {name, effect} = text.skillText[id];
        const skill = rules.skills[id];
        if (!name.trim() || !effect.trim()) throw new Error('Incomplete skill text for ' + id);
        if (!Number.isInteger(skill.priority) ||
            (skill.uses !== undefined && (!Number.isInteger(skill.uses) || skill.uses < 1)) ||
            (skill.randomTarget !== undefined && typeof skill.randomTarget !== 'boolean'))
            throw new Error('Invalid skill definition for ' + id);
        const time = times[id] = timing(skill);
        skills[id] = { name, trigger: time.trigger, effect };
        if (time.kinds.includes('passive')) passiveSkills.push(id);
        if (time.kinds.includes('speech')) speechSkills.push(id);
        if (skill.randomTarget) randomTargetSkills.push(id);
        if (icons.has(id)) skillGlyphs.push(id);
    }
    for (const id of roleKeys) {
        const {name, summary, play} = text.roleText[id];
        const {faction, native, copied, group} = rules.roles[id];
        if (!name.trim() || !summary.trim() || !play.trim()) throw new Error('Incomplete role text for ' + id);
        if (!emblems.has(id)) throw new Error('Missing role emblem in cards.svg for ' + id);
        if (!Number.isInteger(faction) || !Object.hasOwn(factions, faction) || !Object.hasOwn(groups, group))
            throw new Error('Unknown faction or victory group for ' + id);
        if (!Array.isArray(native) || !Array.isArray(copied)) throw new Error('Invalid skill lists for ' + id);
        for (const key of [...native, ...copied])
            if (!Object.hasOwn(skills, key)) throw new Error(id + ' references unknown skill ' + key);
        roles[id] = { name, faction: factions[faction], summary, play, nativeSkills: [...native].sort((a,b) => rules.skills[a].enumId - rules.skills[b].enumId) };
    }
    for (const id of templateKeys) {
        const name = text.presetNames[id];
        const {deck, sheriff, sheriffBadgeExplosion, victory, revealEliminatedRoles, firstNightActions, witchSelfSave} = rules.presets[id];
        if (!name.trim() || !Array.isArray(deck) || !deck.length) throw new Error('Incomplete preset ' + id);
        if (![sheriff, revealEliminatedRoles, firstNightActions].every(value => typeof value === 'boolean') ||
            !['forbidden', 'first_night_only', 'allowed'].includes(witchSelfSave) ||
            !Object.hasOwn(badgeExplosion.modes, sheriffBadgeExplosion) || !['eliminate_group', 'eliminate_faction'].includes(victory))
            throw new Error('Invalid preset rules for ' + id);
        let players = 0;
        for (const [key, count] of deck) {
            if (!Object.hasOwn(roles, key) || !Number.isInteger(count) || count < 1) throw new Error('Invalid card ' + key + ' in ' + id);
            players += count;
        }
        const ordered = [...deck].sort(([a],[b]) => rules.roles[a].enumId - rules.roles[b].enumId);
        templates[id] = { name, deck: ordered, players, rules: { victory, revealEliminatedRoles, sheriff, sheriffBadgeExplosion, firstNightActions, witchSelfSave } };
    }
    return { facts:rules, roles, skills, templates, roleKeys, skillKeys, templateKeys, passiveSkills, speechSkills, randomTargetSkills, skillGlyphs, times, groups, text };
}

export function typescript({facts, times, roles, skills, templates, roleKeys, skillKeys, templateKeys, passiveSkills, speechSkills, randomTargetSkills, skillGlyphs}) {
    const lines = ['// Generated by scripts/catalog.mjs from GAME_LOGIC. Text lives in src/i18n/locales.'];
    const ruleData = {
        roles:Object.fromEntries(roleKeys.map(id=>[id,{faction:facts.roles[id].faction, nativeSkills:roles[id].nativeSkills}])),
        // The label describes how a skill starts. The server supplies each follow-up decision.
        skills:Object.fromEntries(skillKeys.map(id=>[id,times[id].kinds[0]])),
        templates:Object.fromEntries(templateKeys.map(id=>{const {name,...data}=templates[id]; return [id,data];})),
    };
    for (const [key, data] of Object.entries(ruleData))
        lines.push('export const ' + key + ' = ' + JSON.stringify(data, null, 4) + ' as const;');
    // Object.keys would move integer-like protocol keys ahead of their enum positions.
    for (const [key, ids] of Object.entries({roleKeys, skillKeys, templateKeys}))
        lines.push('export const ' + key + ' = ' + JSON.stringify(ids) + ' as const;');
    for (const [key, ids] of Object.entries({passiveSkills, speechSkills, randomTargetSkills, skillGlyphs}))
        lines.push('export const ' + key + ': ReadonlySet<string> = new Set<string>(' + JSON.stringify(ids) + ');');
    return lines.join('\n') + '\n';
}

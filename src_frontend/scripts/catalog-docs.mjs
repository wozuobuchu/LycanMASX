const code = value => '`' + value + '`';
const list = (values, label) => values.map(label).join('、') || '无';
function table(header, rows) {
    const format = cells => '| ' + cells.map(cell => String(cell).replaceAll('|', '&#124;').replace(/\r?\n/g, '<br>')).join(' | ') + ' |';
    return [format(header), format(header.map(() => '---')), ...rows.map(format)].join('\n');
}

// Replace only named regions. A missing or repeated marker must never swallow hand-written rulings.
export function replaceSection(markdown, key, body) {
    const start = '<!-- catalog:' + key + ' -->', end = '<!-- /catalog:' + key + ' -->';
    const first = markdown.indexOf(start), last = markdown.indexOf(end);
    const offset = first + start.length;
    if (first < 0 || last < offset || first !== markdown.lastIndexOf(start) || last !== markdown.lastIndexOf(end) ||
        /<!-- \/?catalog:/.test(markdown.slice(offset, last)))
        throw new Error('Missing or ambiguous catalog markers for ' + key);
    const eol = markdown.startsWith('\r\n', offset) ? '\r\n' : '\n';
    return markdown.slice(0, offset) + eol + eol + body.replace(/\r?\n/g, eol) + eol + eol + markdown.slice(last);
}

export function renderDocs(protocol, rules, facts, catalog) {
    const {roles, skills, templates, roleKeys, skillKeys, templateKeys, times, groups} = catalog;
    const {roleText, skillText} = catalog.text;
    const skillName = key => skills[key].name;
    const kinds = { passive: '自动', night: '夜间主动', speech: '发言主动', decision: '决策' };
    const counts = Object.values(times);
    const count = kind => counts.filter(t => t.kinds.includes(kind)).length;
    protocol = replaceSection(protocol, 'roles', table(['角色 key', '中文名', '初始阵营', '原生技能 key'],
        roleKeys.map(key => {
            const role = roles[key];
            return [code(key), role.name, role.faction, list(role.nativeSkills, code)];
        })));
    protocol = replaceSection(protocol, 'skills', table(['技能 key', '中文短名', '交互方式', '玩家看到的含义'],
        skillKeys.map(key => {
            const skill = skills[key];
            return [code(key), skill.name, skill.trigger, skill.effect];
        })));
    protocol = replaceSection(protocol, 'presets', table(['预设 key', '中文名', '游玩席'],
        templateKeys.map(key => [code(key), templates[key].name, templates[key].players])));

    rules = replaceSection(rules, 'decks', table(['模板', '静态 key', '完整配牌'],
        templateKeys.map(key => [templates[key].name, code(key), list(templates[key].deck, ([id, n]) => (n > 1 ? n + ' ' : '') + roles[id].name)])));
    rules = replaceSection(rules, 'roles', table(['身份牌（静态 key）', '初始阵营／胜负分组', '原生技能', '模仿所得技能'],
        roleKeys.map(key => {
            const role = roles[key], {group, copied} = facts.roles[key];
            const copiedSkills = [...copied].sort((a,b) => facts.skills[a].enumId - facts.skills[b].enumId);
            const note = roleText[key].copyNote;
            return [role.name + '（' + code(key) + '）', role.faction + '／' + groups[group], list(role.nativeSkills, skillName),
                list(copiedSkills, skillName) + (note ? '（' + note + '）' : '')];
        })));
    const overlap = counts.some(t => t.kinds.length > 1);
    rules = replaceSection(rules, 'totals', `服务端共登记 ${counts.length} 个技能。${count('night')} 个在夜间子窗主动使用，${count('speech')} 个在发言期间主动使用，均由玩家提交 \`use_skill\`。${overlap ? '' : '另有 '}${count('decision')} 个由持有人在独立窗口提交 \`decision\`，${count('passive')} 个由服务端自动触发。${overlap ? '跨时机技能在各适用时机分别计数。' : ''}`);
    rules = replaceSection(rules, 'skills', table(['技能（静态 key）', '交互方式与时点', '优先级', '每实例局内次数', '目标、生效条件与可见结果'],
        skillKeys.map(key => {
            const skill = facts.skills[key];
            const {kinds: interactions, when} = times[key];
            return [skillName(key) + '（' + code(key) + '）', interactions.map(kind => kinds[kind]).join('／') + ' · ' + when, skill.priority, skill.uses ?? '不限',
                skills[key].effect + (skillText[key].ruleNote ?? '')];
        })));
    return { protocol, rules };
}

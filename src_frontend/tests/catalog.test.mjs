import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { resolveConfig } from 'vite';
import { catalogInputs, generateCatalog, writeChanges } from '../scripts/catalog.mjs';
import { makeCatalog } from '../scripts/catalog-data.mjs';
import { catalogDevPlugin } from '../scripts/catalog-dev.mjs';
import { renderDocs, replaceSection } from '../scripts/catalog-docs.mjs';
import { roleIndex, skillIndex, templateIndex, orderedDeck, roles, skills, templates, randomTargetSkills, skillGlyphs, speechSkills } from '../src/data/catalog.ts';

const facts = JSON.parse(readFileSync(new URL('../../docs/game-catalog.json', import.meta.url), 'utf8'));

test('compiled catalog, published tables and the offline game agree', () => {
    generateCatalog('check');
    for (const [source, result] of [[facts.roles, roles], [facts.skills, skills], [facts.presets, templates]])
        assert.deepEqual(Object.keys(result).sort(), Object.keys(source).sort());
    for (const [id, role] of Object.entries(facts.roles)) assert.deepEqual(roles[id].nativeSkills, [...role.native].sort(skillIndex.compare));
    for (const [id, preset] of Object.entries(facts.presets)) {
        const {deck, enumId, ...rules} = preset;
        assert.deepEqual(templates[id].deck, [...deck].sort(([a],[b]) => roleIndex.compare(a,b)));
        assert.deepEqual(templates[id].rules, rules);
    }
    assert.equal(skills.shoot.trigger, '决策响应');
    assert.equal(skills.detect_neighbor_wolf.trigger, '自动触发');
    assert.equal(skills.wolf_attack.trigger, '主动技能');
    assert.ok(speechSkills.has('duel') && !speechSkills.has('seal_deities'));
    assert.ok(randomTargetSkills.has('dream') && !randomTargetSkills.has('poison'));
    assert.ok(skillGlyphs.has('crow_curse') && !skillGlyphs.has('question'));
});

test('C++ enum numbers drive every catalog, including filtered decks and unknown keys', () => {
    for (const [data,index] of [[facts.roles,roleIndex],[facts.skills,skillIndex],[facts.presets,templateIndex]]) {
        const keys = Object.keys(data).sort((a,b) => data[a].enumId - data[b].enumId);
        assert.deepEqual(index.keys,keys);
        assert.deepEqual(index.byId,[undefined,...keys]);
        assert.equal(index.byId[keys.length+1],undefined);
        assert.equal(index.id.unknown,undefined);
        for (const key of keys) {
            assert.equal(index.id[key],data[key].enumId);
            assert.equal(index.byId[index.id[key]],key);
        }
    }
    assert.deepEqual(orderedDeck({unknown:2,crow:1,villager:3}),[['villager',3],['crow',1],['unknown',2]]);
});

test('shuffled facts and text cannot override enum order or silently change target indices', () => {
    const {rules,text} = sample();
    for (const [section,labels] of [['roles','roleText'],['skills','skillText'],['presets','presetNames']]) {
        const [key] = Object.keys(rules[section]);
        rules[section] = {second:{...rules[section][key],enumId:2},...rules[section]};
        text[labels] = {second:text[labels][key],...text[labels]};
    }
    const build = () => makeCatalog(rules,'<symbol id="watcher"/><symbol id="second"/>','',text);
    const catalog = build();
    assert.deepEqual(Object.keys(catalog.roles),['watcher','second']);
    assert.deepEqual(Object.keys(catalog.skills),['watch','second']);
    assert.deepEqual(Object.keys(catalog.templates),['example','second']);
    const extra = rules.skills.second;
    rules.skills['2'] = {...extra,enumId:3};
    text.skillText['2'] = text.skillText.second;
    assert.deepEqual(build().skillKeys,['watch','second','2']);
    delete rules.skills['2'];
    delete text.skillText['2'];
    for (const items of Object.values(rules)) {
        for (const id of [undefined,0,-1,1,1.5,3,'2']) {
            items.second.enumId = id;
            assert.throws(build,/enumId/);
        }
        items.second.enumId = 2;
    }
});

function sample() {
    const rules = {
        roles: { watcher: {enumId:1, faction: 1, group: 'deity', native: ['watch'], copied: []} },
        skills: { watch: {enumId:1, trigger: 'active', night: 'seer', randomTarget: true, priority: 500} },
        presets: { example: {...facts.presets.standard, deck: [['watcher', 4]]} },
    };
    const text = {
        roleText: {watcher: {name: '守望者', summary: '简介', play: '玩法'}},
        skillText: {watch: {name: '守望', effect: '查验'}},
        presetNames: {example: '示例'},
    };
    return {rules, text, build: () => makeCatalog(rules, '<symbol id="watcher"/>', '<symbol id="watch"/>', text)};
}

test('invalid catalog data fails dev config before Vite allocates a server', async () => {
    const {rules, build} = sample();
    rules.roles.watcher.native.push('missing');
    const plugin = catalogDevPlugin(catalogInputs, build);
    await assert.rejects(resolveConfig({configFile:false, envFile:false, plugins:[plugin]}, 'serve'), /watcher.*missing/);
});

test('dev server reloads the catalog on edits and file replacement', () => {
    const watcher = new EventEmitter();
    watcher.add = paths => assert.deepEqual(paths, catalogInputs);
    let restarts = 0;
    const {build} = sample();
    catalogDevPlugin(catalogInputs, build).configureServer({watcher, restart: () => ++restarts});
    watcher.emit('change', catalogInputs[0]);
    assert.equal(restarts, 1);
    watcher.emit('add', catalogInputs[1]);
    assert.equal(restarts, 2);
    watcher.emit('add', catalogInputs[0] + '.tmp');
    assert.equal(restarts, 2);
});

test('a new card, skill and preset need no additional frontend registration', () => {
    const {rules, text, build} = sample();
    text.roleText.watcher.copyNote = '不能模仿';
    text.skillText.watch.ruleNote = '主动查验';
    const catalog = build();
    assert.deepEqual(catalog.roles.watcher.nativeSkills, ['watch']);
    assert.equal(catalog.roles.watcher.faction, '好人');
    assert.equal(catalog.templates.example.players, 4);
    assert.deepEqual(catalog.skillGlyphs, ['watch']);
    assert.deepEqual(catalog.randomTargetSkills, ['watch']);
    const sections = (...names) => names.map(name => '<!-- catalog:' + name + ' -->\n<!-- /catalog:' + name + ' -->').join('\n');
    const docs = renderDocs(sections('roles', 'skills', 'presets'), sections('decks', 'roles', 'totals', 'skills'), rules, catalog);
    assert.match(docs.protocol, /守望者/);
    assert.match(docs.rules, /不能模仿/);
    assert.match(docs.rules, /主动查验/);
});

test('one skill can be offered at night, during speech and for an independent decision', () => {
    const {rules,build} = sample();
    rules.skills.watch.windows = ['day_speech','tie_speech','after_vote'];
    const catalog = build();
    assert.deepEqual(catalog.speechSkills,['watch']);
    assert.deepEqual(catalog.times.watch.kinds,['night','speech','decision']);
    assert.equal(catalog.skills.watch.trigger,'主动技能');
    const sections = (...names) => names.map(name => '<!-- catalog:' + name + ' -->\n<!-- /catalog:' + name + ' -->').join('\n');
    const docs = renderDocs(sections('roles','skills','presets'),sections('decks','roles','totals','skills'),rules,catalog);
    assert.match(docs.rules, /夜间主动／发言主动／决策 · 查验、普通／PK 发言、投票后/);
    assert.match(docs.rules, /共登记 1 个技能。1 个在夜间子窗主动使用，1 个在发言期间主动使用/);
});

test('catalog rejects malformed skill metadata and incompatible preset rules', () => {
    for (const override of [{priority: undefined}, {uses: 0}, {randomTarget: 'false'}, {windows: ['day_speech','unknown']},
        {windows: []}, {windows: ['day_speech','day_speech']}, {night:undefined}, {trigger:'night_start',windows:['day_speech']}]) {
        const {rules, build} = sample();
        Object.assign(rules.skills.watch, override);
        assert.throws(build, /skill (definition|window)/);
    }
    for (const override of [{sheriff: 'false'}, {victory: undefined}, {sheriffBadgeExplosion: 'invalid'}, {witchSelfSave: undefined}, {witchSelfSave: 'first'}]) {
        const {rules, build} = sample();
        Object.assign(rules.presets.example, override);
        assert.throws(build, /preset rules.*example/);
    }
});

test('only actual SVG symbol IDs count as emblems and glyphs', () => {
    const {rules, text} = sample();
    const missing = '<!-- <symbol id="watcher"/> --><symbol data-id="watcher"/>';
    assert.throws(() => makeCatalog(rules, missing, '', text), /emblem.*watcher/);
    const result = makeCatalog(rules, '<symbol id = "watcher"/>', "<symbol id = 'watch'/>", text);
    assert.deepEqual(result.skillGlyphs, ['watch']);
});

test('invalid catalog inputs identify missing text, stale entries, art and dangling references', () => {
    const {rules, text, build} = sample();
    assert.throws(() => makeCatalog(rules, '', '', text), /emblem.*watcher/);
    rules.roles.watcher.copied.push('missing');
    assert.throws(build, /watcher.*missing/);
    rules.roles.watcher.copied.pop();
    rules.skills.watch.night = 'unknown';
    assert.throws(build, /window.*unknown/);
    rules.skills.watch.night = 'seer';
    rules.presets.example.deck[0][0] = 'missing';
    assert.throws(build, /missing.*example/);
    text.roleText.stale = {};
    assert.throws(build, /role.*stale/);
    delete text.roleText.stale;
    delete text.skillText.watch;
    assert.throws(build, /skill.*watch/);
});

test('catalog publishing touches only unique named regions', () => {
    const original = 'before\n<!-- catalog:roles -->\nold\n<!-- /catalog:roles -->\nafter';
    const result = replaceSection(original, 'roles', 'new');
    assert.equal(result, original.replace('old', '\nnew\n'));
    assert.equal(replaceSection(result, 'roles', 'new'), result);
    assert.throws(() => replaceSection(original + original, 'roles', ''), /markers/);
    assert.throws(() => replaceSection(original, 'skills', ''), /markers/);
    assert.throws(() => replaceSection(original.replace('old', '<!-- catalog:skills -->'), 'roles', ''), /markers/);
    const crlf = original.replaceAll('\n', '\r\n');
    assert.equal(replaceSection(crlf, 'roles', 'a\nb'), crlf.replace('old', '\r\na\r\nb\r\n'));
});

test('a failed catalog write leaves existing files unchanged and removes staged data', () => {
    const dir = mkdtempSync(new URL('../build/catalog-test-', import.meta.url));
    const file = join(dir, 'first.md');
    try {
        writeFileSync(file, 'old');
        assert.throws(() => writeChanges([[file, 'new'], [join(dir, 'missing', 'second.md'), 'second']]), {code: 'ENOENT'});
        assert.equal(readFileSync(file, 'utf8'), 'old');
        assert.deepEqual(readdirSync(dir), ['first.md']);
        writeChanges([[file, 'new']]);
        assert.equal(readFileSync(file, 'utf8'), 'new');
    } finally {
        rmSync(file, {force: true});
        rmdirSync(dir);
    }
});

test('a late publish failure rolls back both replaced and newly created files', () => {
    const dir = mkdtempSync(new URL('../build/catalog-test-', import.meta.url));
    const existing = join(dir, 'protocol.md'), created = join(dir, 'rules.md'), blocked = join(dir, 'catalog.json');
    function* changes() {
        yield [existing, 'replaced'];
        yield [created, 'new'];
        yield [blocked, 'published'];
        // Simulate a conflicting directory appearing after staging, before the final rename.
        mkdirSync(blocked);
    }
    try {
        writeFileSync(existing, 'original');
        assert.throws(() => writeChanges(changes()), error => error.dest === blocked);
        assert.equal(readFileSync(existing, 'utf8'), 'original');
        assert.deepEqual(readdirSync(dir).sort(), ['catalog.json', 'protocol.md']);
    } finally {
        rmSync(existing, {force: true});
        rmSync(created, {force: true});
        rmdirSync(blocked);
        rmdirSync(dir);
    }
});

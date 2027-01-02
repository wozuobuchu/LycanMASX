import assert from 'node:assert/strict';
import { roles, skills as skillCatalog } from '../src/data/catalog.ts';
import { readFile, readdir } from 'node:fs/promises';

const backend = new URL('../../src_backend/', import.meta.url);

// Check what the browser renders against the published dictionary and deck tables.
export async function checkGuide(page) {
    const [protocol, rules, published] = await Promise.all(
        ['BACKEND_PROTOCOL.md', 'src/GAME_LOGIC/RULES.md', '../docs/game-catalog.json']
            .map(file => readFile(new URL(file, backend), 'utf8'))
    );
    const facts = JSON.parse(published);
    const expectedRoles = new Map([...protocol.matchAll(/^\| `(\w+)` \| ([^|]+?) \| (好人|狼人|咒狐) \| ([^|]+?) \|/gm)]
        .map(([, key, name, faction, skills]) => [key, { name, faction, skills: [...skills.matchAll(/`(\w+)`/g)].map(m => m[1]) }]));
    const expectedSkills = new Map([...protocol.matchAll(/^\| `(\w+)` \| ([^|]+?) \| (主动技能|决策响应|自动触发) \|/gm)]
        .map(([, key, name, trigger]) => [key, { name, trigger }]));
    const expectedTemplates = new Map([...protocol.matchAll(/^\| `(\w+)` \| ([^|]+?) \| (\d+) \|\s*$/gm)]
        .map(([, key, name, players]) => [key, { name, players: Number(players) }]));
    const deckLists = new Map([...rules.matchAll(/^\| [^|`]+ \| `(\w+)` \| ([^|`]+?) \|\s*$/gm)]
        .map(([, key, deck]) => [key, deck]));
    assert.deepEqual(new Set(deckLists.keys()), new Set(expectedTemplates.keys()));

    const cards = page.locator('.role-card');
    const portraitFiles = new Set(await readdir(new URL('../assets/roles/', import.meta.url)));
    await cards.first().waitFor();
    const renderedRoles = await cards.evaluateAll(items => items.map(card => {
        const art = card.querySelector('.role-art');
        const box = art.getBoundingClientRect();
        const emblem = art.querySelector('.role-emblem use');
        return {
            key: card.dataset.role, name: card.querySelector('h3').innerText,
            faction: card.querySelector('small').innerText, ability: card.querySelector('p').innerText,
            text: card.innerText, ratio: box.width / box.height, background: getComputedStyle(art).backgroundImage,
            frame: getComputedStyle(art, '::after').backgroundImage,
            awakeningMark: !!art.querySelector('.awakening-mark')?.getBoundingClientRect().width,
            emblem: emblem?.getAttribute('href'), emblemWidth: emblem?.getBBox().width,
            portraits: [...art.querySelectorAll('img')].map(img => ({ src: img.getAttribute('src'), width: img.naturalWidth })),
        };
    }));
    assert.equal(renderedRoles.length, expectedRoles.size);
    assert.deepEqual(renderedRoles.map(role => role.key), [...expectedRoles.keys()]);
    const guideUrl = page.url();
    for (const role of renderedRoles) {
        const expected = expectedRoles.get(role.key);
        assert.equal(role.name, expected.name);
        assert.equal(role.faction, expected.faction + '阵营');
        assert.equal(role.ability, roles[role.key].brief);
        assert.doesNotMatch(role.text, /席|座号|配牌|×/);
        assert.ok(Math.abs(role.ratio - 2 / 3) < 0.001, role.name);
        assert.match(role.background, /\/card-background-[\w-]+\.svg/);
        assert.match(role.frame, /\/card-frame-[\w-]+\.svg/);
        const awakened = expected.name.startsWith('觉醒');
        const original = awakened ? renderedRoles.find(other => other.name === expected.name.slice(2)) : role;
        assert.ok(original, role.key);
        assert.equal(role.awakeningMark, awakened, role.key);
        const format = ['png', 'svg', 'webp'].find(ext => portraitFiles.has(`${original.key}.${ext}`));
        assert.equal(role.portraits.length, format ? 1 : 0, role.key);
        assert.equal(role.emblem, format ? undefined : '#' + role.key, role.key);
        if (!format) assert.ok(role.emblemWidth > 0, role.key);
        if (format) {
            const extension = format === 'svg' ? 'svg' : 'webp';
            assert.match(role.portraits[0].src, new RegExp(`/${original.key}-[\\w-]+\\.${extension}$`));
            assert.equal(role.portraits[0].src, original.portraits[0].src, role.key);
            assert.ok(role.portraits[0].width > 0 && (format === 'svg' || role.portraits[0].width <= 160), role.key);
        }
        const button = page.getByRole('button', { name: role.name, exact: true });
        await button.click();
        const detail = page.getByRole('dialog', { name: role.name, exact: true });
        await detail.waitFor();
        assert.ok(await detail.evaluate(el => el.matches(':modal')));
        assert.equal(page.url(), guideUrl);
        assert.equal(await detail.locator('.ability').innerText(), roles[role.key].summary);
        assert.equal(await detail.locator('.reference-play').innerText(), roles[role.key].play);
        assert.equal(await detail.getByTitle('初始阵营').innerText(), role.faction);
        const glyph = detail.locator('.stage .role-emblem use');
        assert.equal((await glyph.getAttribute('href')).split('#')[1], role.key);
        assert.ok(await glyph.evaluate(el => el.getBBox().width > 0), role.key);
        const art = await detail.locator('.role-art').boundingBox();
        assert.ok(art.width > 200 && art.height > 200);
        assert.equal(await detail.locator('.awakening-mark').isVisible(), awakened, role.key);
        const emblem = await detail.locator('.role-art .role-emblem').boundingBox();
        assert.ok(emblem.x >= art.x && emblem.y >= art.y && emblem.y + emblem.height <= art.y + art.height + 1);
        assert.ok(format ? emblem.width < art.width * .2 : emblem.width >= Math.min(art.width,art.height) * .4, role.key);
        assert.equal(await detail.locator('.thumb[aria-current=true]').getAttribute('aria-label'),'切换至' + role.name);
        const detailLayers = await detail.locator('.role-art').evaluate(el => getComputedStyle(el).backgroundImage);
        const portraitLayer = format ? `url("${new URL(role.portraits[0].src, guideUrl).href}")` : 'none';
        assert.equal(detailLayers.split(', ')[0], portraitLayer, role.key);
        const skills = await detail.locator('dt').evaluateAll(terms => terms.map(term => ({
            name: term.firstChild.textContent.trim(), trigger: term.querySelector('small').innerText,
        })));
        assert.deepEqual(skills, expected.skills.map(id => expectedSkills.get(id)), role.name);
        const effects = await detail.locator('dd').allInnerTexts();
        assert.equal(effects.length, expected.skills.length);
        assert.deepEqual(effects, expected.skills.map(id => skillCatalog[id].effect));
        assert.equal(await detail.getByText('无原生技能', { exact: true }).count(), expected.skills.length ? 0 : 1);
        await detail.getByRole('button', { name: '关闭角色详情' }).click();
        await detail.waitFor({ state: 'detached' });
        assert.ok(await button.evaluate(el => el === document.activeElement));
    }

    await page.getByRole('link', { name: '模板图鉴' }).click();
    const entries = page.getByRole('list', { name: '模板图鉴' }).getByRole('listitem');
    await entries.first().waitFor();
    assert.deepEqual(await entries.evaluateAll(items => items.map(el => el.dataset.template)), [...expectedTemplates.keys()]);
    const seen = new Set();
    for (const entry of await entries.all()) {
        const button = entry.getByRole('button');
        const key = await entry.getAttribute('data-template');
        const name = await button.innerText();
        const players = parseInt(await entry.locator('small').innerText(), 10);
        await button.click();
        const detail = page.getByRole('dialog', { name, exact: true });
        assert.ok(await detail.evaluate(el => el.matches(':modal')));
        const deck = await detail.getByRole('list', { name: name + '配牌' }).getByRole('listitem').evaluateAll(items =>
            items.map(item => ({
                key: item.dataset.role, label: item.innerText.trim(), count: Number(item.querySelector('b').innerText.slice(1)),
                emblem: item.querySelector('use').getAttribute('href').split('#')[1],
                glyphWidth: item.querySelector('use').getBBox().width,
            })));
        const template = { key, name, players, deck };
        const preset = facts.presets[key];
        const badgeRule = preset.sheriffBadgeExplosion === 'single' ? '固定单爆' : '固定双爆';
        const rules = await detail.getByRole('list',{name:'房间规则'}).getByRole('listitem').allTextContents();
        assert.ok(rules.includes('自爆吞警徽 ' + badgeRule), key);
        assert.ok(rules.includes(preset.victory === 'eliminate_faction' ? '屠城' : '屠边'), key);
        assert.ok(rules.includes(preset.sheriff ? '有警长' : '无警长'), key);
        const selfSave = key === 'ten_miracle_merchant' ? '仅首夜' : '禁止';
        const hasWitch = deck.some(role => ['witch', 'awakened_witch'].includes(role.key));
        assert.deepEqual(rules.filter(label => label.startsWith('女巫自救')), hasWitch ? ['女巫自救 ' + selfSave] : [], key);
        assert.ok(rules.includes(preset.revealEliminatedRoles ? '出局亮牌' : '出局不亮牌'), key);
        assert.equal(rules.includes('咒狐可截胜'), deck.some(role => role.key === 'cursed_fox'), key);
        seen.add(template.key);
        assert.deepEqual({ name: template.name, players: template.players }, expectedTemplates.get(template.key));
        assert.equal(template.deck.reduce((total, role) => total + role.count, 0), template.players);
        const labels = template.deck.map(role => {
            const expected = expectedRoles.get(role.key);
            assert.ok(expected, role.key);
            assert.equal(role.emblem, role.key);
            assert.ok(role.glyphWidth > 0, role.key);
            assert.equal(role.label.replace(/\s/g, ''), expected.name + '×' + role.count);
            return expected.name + '×' + role.count;
        });
        const expectedDeck = deckLists.get(template.key).split('、').map(card => {
            const [, count, name] = /^(?:(\d+) )?(.+)$/.exec(card);
            return name + '×' + (count ?? '1');
        });
        assert.deepEqual(labels, expectedDeck, template.key);
        await detail.getByRole('button', { name: '关闭模板详情' }).click();
        await detail.waitFor({ state: 'detached' });
        assert.ok(await button.evaluate(el => el === document.activeElement));
    }
    assert.deepEqual(seen, new Set(expectedTemplates.keys()));
}

import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';

const backend = new URL('../../src_backend/', import.meta.url);

// Check what the browser renders against the published dictionary and deck tables.
export async function checkGuide(page) {
    const [protocol, basic, extended] = await Promise.all(
        ['BACKEND_PROTOCOL.md', 'src/GAME_LOGIC/README.md', 'src/GAME_LOGIC/RULES.md']
            .map(file => readFile(new URL(file, backend), 'utf8'))
    );
    const expectedRoles = new Map([...protocol.matchAll(/^\| `(\w+)` \| ([^|]+?) \| (好人|狼人|咒狐) \| ([^|]+?) \|/gm)]
        .map(([, key, name, faction, skills]) => [key, { name, faction, skills: [...skills.matchAll(/`(\w+)`/g)].map(m => m[1]) }]));
    const expectedSkills = new Map([...protocol.matchAll(/^\| `(\w+)` \| ([^|]+?) \| (主动技能|决策响应|自动触发) \|/gm)]
        .map(([, key, name, trigger]) => [key, { name, trigger }]));
    const expectedTemplates = new Map([...protocol.matchAll(/^\| `(\w+)` \| ([^|]+?) \| (\d+) \|\s*$/gm)]
        .map(([, key, name, players]) => [key, { name: name.replace(/^6人/, '六人'), players: Number(players) }]));
    const deckLists = new Map([
        ...[...basic.matchAll(/^\| `(\w+)`(?:（默认）)? \| \d+ \| ([^|]+?) \|/gm)].map(m => [m[1], m[2]]),
        ...[...extended.matchAll(/^\| [^|`]+ \| `(\w+)` \| ([^|`]+?) \|\s*$/gm)].map(m => [m[1], m[2]]),
    ]);

    const cards = page.locator('.role-card');
    const portraitFiles = new Set(await readdir(new URL('../assets/roles/', import.meta.url)));
    await cards.first().waitFor();
    const renderedRoles = await cards.evaluateAll(items => items.map(card => {
        const art = card.querySelector('.role-art');
        const box = art.getBoundingClientRect();
        return {
            key: card.dataset.role, name: card.querySelector('h3').innerText,
            faction: card.querySelector('small').innerText, ability: card.querySelector('p').innerText,
            text: card.innerText, ratio: box.width / box.height, background: getComputedStyle(art).backgroundImage,
            frame: getComputedStyle(art, '::after').backgroundImage,
            portraits: [...art.querySelectorAll('img')].map(img => ({ src: img.getAttribute('src'), width: img.naturalWidth })),
        };
    }));
    assert.equal(renderedRoles.length, 48);
    assert.deepEqual(new Set(renderedRoles.map(role => role.key)), new Set(expectedRoles.keys()));
    const guideUrl = page.url();
    for (const role of renderedRoles) {
        const expected = expectedRoles.get(role.key);
        assert.equal(role.name, expected.name);
        assert.equal(role.faction, expected.faction + '阵营');
        assert.ok(role.ability.trim().length > 0);
        assert.doesNotMatch(role.text, /席|座号|配牌|×/);
        assert.ok(Math.abs(role.ratio - 2 / 3) < 0.001, role.name);
        assert.match(role.background, /\/card-background-[\w-]+\.svg/);
        assert.match(role.frame, /\/card-frame-[\w-]+\.svg/);
        const format = ['png', 'svg', 'webp'].find(ext => portraitFiles.has(`${role.key}.${ext}`));
        assert.equal(role.portraits.length, format ? 1 : 0, role.key);
        if (format) {
            const extension = format === 'svg' ? 'svg' : 'webp';
            assert.match(role.portraits[0].src, new RegExp(`/${role.key}-[\\w-]+\\.${extension}$`));
            assert.ok(role.portraits[0].width > 0 && (format === 'svg' || role.portraits[0].width <= 160), role.key);
        }
        const button = page.getByRole('button', { name: role.name, exact: true });
        await button.click();
        const detail = page.getByRole('dialog', { name: role.name, exact: true });
        await detail.waitFor();
        assert.ok(await detail.evaluate(el => el.matches(':modal')));
        assert.equal(page.url(), guideUrl);
        assert.equal(await detail.locator('.ability').innerText(), role.ability);
        assert.equal(await detail.getByTitle('初始阵营').innerText(), role.faction);
        const glyph = detail.locator('.role-emblem use');
        assert.equal((await glyph.getAttribute('href')).split('#')[1], role.key);
        assert.ok(await glyph.evaluate(el => el.getBBox().width > 0), role.key);
        const art = await detail.locator('.role-art').boundingBox();
        assert.ok(art.width > 64 && Math.abs(art.width / art.height - 2 / 3) < 0.001);
        const emblem = await detail.locator('.role-art .role-emblem').boundingBox();
        assert.ok(Math.abs(emblem.x - art.x - art.width * 0.07) < 1, role.key);
        assert.ok(Math.abs(art.y + art.height - emblem.y - emblem.height - art.height * 0.05) < 1, role.key);
        const detailLayers = await detail.locator('.role-art').evaluate(el => getComputedStyle(el).backgroundImage);
        const portraitLayer = format ? `url("${new URL(role.portraits[0].src, guideUrl).href}")` : 'none';
        assert.equal(detailLayers.split(', ')[0], portraitLayer, role.key);
        assert.match(detailLayers, /\/card-background-[\w-]+\.svg/);
        const skills = await detail.locator('dt').evaluateAll(terms => terms.map(term => ({
            name: term.firstChild.textContent.trim(), trigger: term.querySelector('small').innerText,
        })));
        assert.deepEqual(skills, expected.skills.map(id => expectedSkills.get(id)), role.name);
        const effects = await detail.locator('dd').allInnerTexts();
        assert.equal(effects.length, expected.skills.length);
        assert.ok(effects.every(effect => effect.trim().length > 0));
        assert.equal(await detail.getByText('无原生技能', { exact: true }).count(), expected.skills.length ? 0 : 1);
        await detail.getByRole('button', { name: '关闭角色详情' }).click();
        await detail.waitFor({ state: 'detached' });
        assert.ok(await button.evaluate(el => el === document.activeElement));
    }

    await page.getByRole('link', { name: '模板图鉴' }).click();
    const entries = page.getByRole('list', { name: '模板图鉴' }).getByRole('listitem');
    await entries.first().waitFor();
    assert.equal(await entries.count(), 27);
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
            return (name === '白痴' ? '愚者' : name) + '×' + (count ?? '1');
        });
        assert.deepEqual(labels.sort(), expectedDeck.sort(), template.key);
        await detail.getByRole('button', { name: '关闭模板详情' }).click();
        await detail.waitFor({ state: 'detached' });
        assert.ok(await button.evaluate(el => el === document.activeElement));
    }
    assert.deepEqual(seen, new Set(expectedTemplates.keys()));
}

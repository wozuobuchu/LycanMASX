import assert from 'node:assert/strict';
import { readFile, readdir, stat } from 'node:fs/promises';
import test from 'node:test';
import { publicAvatars, modelAvatars, playerAvatarSymbol } from '../src/data/avatars.ts';
import { previewRooms } from './fixtures/rooms.ts';
import { tablePreview } from './fixtures/table-preview.ts';

const output = new URL('../build/dist/', import.meta.url);

test('table previews follow the reveal rule of generated and locally composed rooms', () => {
    assert.equal(tablePreview(previewRooms.six_player_open, 'day').eliminated.role, 'villager');
    assert.equal(tablePreview(previewRooms.eight_guard, 'day').eliminated.role, undefined);
});

test('released portraits resolve saved avatar IDs independently of the Bot flag', async () => {
    const assets = new URL('assets/', output);
    const sheets = (await readdir(assets)).filter(file => /^avatars-[\w-]+\.svg$/.test(file));
    assert.equal(sheets.length, 1);
    const svg = await readFile(new URL(sheets[0], assets), 'utf8');
    const symbols = [...svg.matchAll(/<symbol id="([^"]+)"/g)].map(match => match[1]);
    const human = '0', bot = String(1n << 57n);
    const originals = ['owl', 'hare', 'fox', 'deer', 'finch', 'bear'];
    for (const [id, expected] of originals.entries()) {
        assert.equal(playerAvatarSymbol(human, id), expected);
    }
    for (const {id, key} of [...publicAvatars, ...modelAvatars]) {
        assert.equal(playerAvatarSymbol(bot, id), key);
        assert.equal(playerAvatarSymbol(human, id), key);
    }
    assert.deepEqual(symbols.sort(), [...publicAvatars, ...modelAvatars].map(option => option.key).sort());
    assert.equal(playerAvatarSymbol(bot, 255), 'owl');

    const automatic = new Set();
    for (let i = 0n; i < 10000n; i++) automatic.add(playerAvatarSymbol(String((1n << 56n) + i)));
    assert.deepEqual(automatic, new Set(publicAvatars.map(option => option.key)));
    assert.equal(playerAvatarSymbol('72057594037927938'), 'lighthouse');
});

test('release HTML loads the compiled frontend module', async () => {
    const html = await readFile(new URL('index.html', output), 'utf8');
    assert.match(html, /<title>狼人杀<\/title>/);
    assert.match(html, /<div\b[^>]*\bid="app"/);

    const moduleTag = html.match(/<script\b[^>]*\btype="module"[^>]*>/);
    assert.ok(moduleTag, 'Expected an ES module entry in the release HTML');
    const source = moduleTag[0].match(/\bsrc="\/(assets\/[\w.-]+\.js)"/);
    assert.ok(source, 'Expected the entry module to reference a compiled asset');

    const asset = await stat(new URL(source[1], output));
    assert.ok(asset.isFile() && asset.size > 0, 'Expected a nonempty entry bundle');
});

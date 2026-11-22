import assert from 'node:assert/strict';
import { readFile, stat } from 'node:fs/promises';
import test from 'node:test';

const output = new URL('../build/dist/', import.meta.url);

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

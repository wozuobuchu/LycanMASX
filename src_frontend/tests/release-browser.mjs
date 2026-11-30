import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from 'playwright-core';

export const dist = new URL('../build/dist/', import.meta.url);
const types = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
};

export async function openReleaseBrowser(t, contextOptions = {}, launchOptions = {}) {
    const server = createServer(async (request, response) => {
        const path = new URL(request.url, 'http://localhost').pathname;
        if (path !== '/' && !/^\/assets\/[\w.-]+$/.test(path)) { response.writeHead(404).end(); return; }
        const file = path === '/' ? 'index.html' : path.slice(1);
        try {
            const data = await readFile(new URL(file, dist));
            response.writeHead(200, { 'content-type': types[extname(file)] }).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
    t.after(() => new Promise(done => server.close(done)));
    const origin = 'http://127.0.0.1:' + server.address().port;
    const browser = await chromium.launch({ channel: 'msedge', ...launchOptions });
    t.after(() => browser.close());
    const context = await browser.newContext({ ...contextOptions, serviceWorkers: 'block' });
    context.setDefaultTimeout(10000);
    const unexpectedOrigins = new Set();
    // Provider mocks registered by a test take precedence over this external-request guard.
    await context.route(url => url.origin !== origin, async route => {
        unexpectedOrigins.add(new URL(route.request().url()).origin);
        await route.abort('blockedbyclient');
    });
    t.after(() => assert.deepEqual([...unexpectedOrigins], [], 'Unexpected external request from offline suite'));
    return { origin, context };
}

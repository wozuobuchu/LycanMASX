import assert from 'node:assert/strict';
import {after, before} from 'node:test';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname } from 'node:path';
import { chromium } from 'playwright-core';

export const dist = new URL('../build/dist/', import.meta.url);
const types = {
    '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css',
    '.png': 'image/png', '.svg': 'image/svg+xml', '.webp': 'image/webp',
};

let sharedBrowser;
const scripts=new Map();
const cleanups = new WeakMap();

// Playwright routing disables the browser cache. Concurrent Workers use the same immutable build.
function readAsset(file) {
    const url=new URL(file,dist);
    if (!sharedBrowser || !file.endsWith('.js')) return readFile(url);
    if (!scripts.has(file)) scripts.set(file,readFile(url).catch(error=>{
        scripts.delete(file);
        throw error;
    }));
    return scripts.get(file);
}

// Node stops running later after hooks on failure. Close every context before reporting any error.
function closeAfterTest(t, close) {
    let callbacks = cleanups.get(t);
    if (!callbacks) {
        callbacks = [];
        cleanups.set(t, callbacks);
        t.after(async () => {
            const results = await Promise.allSettled(callbacks.map(dispose => dispose()));
            const errors = results.filter(result => result.status === 'rejected').map(result => result.reason);
            if (errors.length === 1) throw errors[0];
            if (errors.length) throw new AggregateError(errors, 'Release browser cleanup failed');
        });
    }
    callbacks.push(close);
}

// Offline suites opt in. Each call still owns a new origin, context and routes.
export function shareReleaseBrowser() {
    before(async () => { sharedBrowser = await chromium.launch({channel:'msedge'}); });
    after(async () => {
        await sharedBrowser?.close();
        sharedBrowser = undefined;
        scripts.clear();
    });
}

export async function openReleaseBrowser(t, contextOptions = {}, launchOptions = {}) {
    const server = createServer(async (request, response) => {
        const path = new URL(request.url, 'http://localhost').pathname;
        if (path !== '/' && !/^\/assets\/[\w.-]+$/.test(path)) { response.writeHead(404).end(); return; }
        const file = path === '/' ? 'index.html' : path.slice(1);
        try {
            const data = await readAsset(file);
            response.writeHead(200, { 'content-type': types[extname(file)] }).end(data);
        } catch { response.writeHead(404).end(); }
    });
    await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done); });
    const origin = 'http://127.0.0.1:' + server.address().port;
    const unexpectedOrigins = new Set();
    let browser, context;
    closeAfterTest(t, async () => {
        try {
            if (browser === sharedBrowser) await context?.close();
            else await browser?.close();
        } finally {
            await new Promise(done => server.close(done));
        }
        assert.deepEqual([...unexpectedOrigins], [], 'Unexpected external request from offline suite');
    });
    browser = sharedBrowser && !Object.keys(launchOptions).length
        ? sharedBrowser : await chromium.launch({ channel: 'msedge', ...launchOptions });
    context = await browser.newContext({ locale:'zh-CN', ...contextOptions, serviceWorkers: 'block' });
    context.setDefaultTimeout(10000);
    // Provider mocks registered by a test take precedence over this external-request guard.
    await context.route(url => url.origin !== origin, async route => {
        unexpectedOrigins.add(new URL(route.request().url()).origin);
        await route.abort('blockedbyclient');
    });
    return { origin, context };
}

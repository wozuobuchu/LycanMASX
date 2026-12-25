import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../', import.meta.url));

test('recording cleanup uses the selected Edge profile, confirms once and preserves AI and login data', async () => {
    const server = await createServer({ root, configFile:false, envFile:false, logLevel:'error',
        cacheDir:'build/test-results/recordings-vite', server:{host:'127.0.0.1',port:0,hmr:false,watch:null} });
    const dir = join(root, 'build/test-results');
    await mkdir(dir, {recursive:true});
    const data = await mkdtemp(join(dir, 'edge recordings '));
    let context;
    try {
        await server.listen();
        const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
        const profile = 'Profile 1';
        // Headless Edge does not accept a URL handed off by the OS to an existing profile.
        const options = {channel:'msedge',headless:false,args:['--start-minimized','--profile-directory=' + profile]};
        // Closing once persists Preferences, as it would for an existing player profile.
        await (await chromium.launchPersistentContext(data, options)).close();
        context = await chromium.launchPersistentContext(data, options);
        const game = context.pages()[0];
        await game.route(origin + '/', route => route.fulfill({contentType:'text/html',body:'<!doctype html><title>测试</title>'}));
        await game.goto(origin);
        await game.evaluate(async () => {
            const {saveProfile} = await import('/src/ai/profiles.ts');
            const {saveIdentity} = await import('/src/protocol/servers.ts');
            await saveProfile({id:'test',language:'zh-Hans',nickname:'测试',provider:'deepseek',model:'mock',apiKey:'fake-key',reasoningEffort:'off',revision:''});
            saveIdentity('ws://fixture', {user_id:'5',token:'a'.repeat(64),recordingKey:'fixture'});
            window.fixtureRecording = await new Promise((resolve,reject) => {
                const open = indexedDB.open('lycan-game-recordings', 2);
                open.onupgradeneeded = () => open.result.createObjectStore('recordings').put({title:'虚构录像'}, 'fixture');
                open.onsuccess = () => resolve(open.result);
                open.onerror = () => reject(open.error);
            });
        });
        const hasRecordings = () => game.evaluate(async () => (await indexedDB.databases()).some(db=>db.name==='lycan-game-recordings'));
        async function run(answer, onBlocked, expectedExit = 0) {
            const windows = process.platform === 'win32';
            const args = windows ? ['-NoProfile','-ExecutionPolicy','Bypass','-File',join(root,'scripts/clear-recordings.ps1'),
                '-Origin',origin,'-UserDataDir',data,'-ProfileDirectory',profile] :
                [join(root,'scripts/clear-recordings.sh'),'--origin',origin,'--user-data-dir',data,'--profile-directory',profile];
            const child = spawn(windows ? 'powershell.exe' : 'bash', args, {stdio:['pipe','pipe','pipe'],windowsHide:true,timeout:150000});
            const exited = once(child, 'close');
            child.stdin.end(answer + '\n');
            let output = '', errors = '';
            child.stderr.setEncoding('utf8').on('data', chunk => { errors += chunk; });
            for await (const chunk of child.stdout.setEncoding('utf8')) {
                output += chunk;
                if (onBlocked && output.includes('录像库被占用')) {
                    await onBlocked(child);
                    onBlocked = undefined;
                }
            }
            assert.equal((await exited)[0], expectedExit, output + errors);
            assert.equal(output.split('[y/N]').length, 2);
            assert.ok(output.includes(join(data,profile)));
            return output + errors;
        }
        assert.match(await run('n'), /已取消/);
        assert.ok(await hasRecordings());
        const held = await run('y', async child => {
            // Hold the real database past the CLI's 90-second browser startup deadline.
            await delay(91000);
            assert.equal(child.exitCode, null, 'CLI exited with its delete request still pending');
            await game.evaluate(() => window.fixtureRecording.close());
        });
        assert.match(held, /录像库被占用[\s\S]*录像已清空/);
        assert.equal(await hasRecordings(), false);
        assert.match(await run('y'), /录像库已空/);
        assert.equal(await hasRecordings(), false);
        const kept = await game.evaluate(async () => {
            const {profiles} = await import('/src/ai/profiles.ts');
            const {storedIdentity} = await import('/src/protocol/servers.ts');
            return [(await profiles()).map(p=>p.apiKey), storedIdentity('ws://fixture')];
        });
        assert.deepEqual(kept,[['fake-key'],{user_id:'5',token:'a'.repeat(64),recordingKey:'fixture'}]);
        // Even after the startup timer has been disarmed, losing the cleanup tab must release the CLI.
        await game.evaluate(() => new Promise((resolve,reject) => {
            const open = indexedDB.open('lycan-game-recordings');
            open.onsuccess = () => { window.fixtureRecording = open.result; resolve(); };
            open.onerror = () => reject(open.error);
        }));
        const interrupted = await run('y', async () => {
            const cleanup = context.pages().find(page => page.url().includes('/build/run/clear-recordings-'));
            assert.ok(cleanup);
            await cleanup.close();
        }, 1);
        assert.match(interrupted, /清理页面已断开/);
    } finally {
        await context?.close();
        await server.close();
        await rm(data, {recursive:true, force:true, maxRetries:5, retryDelay:200});
    }
});

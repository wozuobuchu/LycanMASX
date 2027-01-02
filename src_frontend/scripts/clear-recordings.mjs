import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const defaultOrigin = 'http://127.0.0.1:5173';
const database = 'lycan-game-recordings';
const project = fileURLToPath(new URL('../', import.meta.url));
const windows = process.platform === 'win32';

function edgePaths() {
    if (windows) {
        const roots = [process.env['ProgramFiles(x86)'], process.env.ProgramFiles, process.env.LOCALAPPDATA].filter(Boolean);
        return { binary: roots.map(root => join(root, 'Microsoft/Edge/Application/msedge.exe')).find(existsSync) ?? 'msedge.exe',
            data: join(process.env.LOCALAPPDATA, 'Microsoft/Edge/User Data') };
    }
    if (process.platform === 'darwin') {
        const app = 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge';
        return { binary: [join('/Applications', app), join(homedir(), 'Applications', app)].find(existsSync) ?? 'msedge',
            data: join(homedir(), 'Library/Application Support/Microsoft Edge') };
    }
    // Linux installations may lack the system-wide microsoft-edge link.
    const binaries = ['/opt/microsoft/msedge/microsoft-edge', '/opt/microsoft/msedge/msedge'];
    return { binary: binaries.find(existsSync) ?? 'microsoft-edge',
        data: join(process.env.XDG_CONFIG_HOME || join(homedir(), '.config'), 'microsoft-edge') };
}

async function confirmed() {
    const input = createInterface({ input: process.stdin });
    try {
        process.stdout.write('确认清空上述录像？[y/N] ');
        for await (const answer of input) return /^(y|yes|是)$/i.test(answer.trim());
        return false;
    } finally { input.close(); }
}

async function servePage(url, marker) {
    const read = () => fetch(url, { redirect: 'error', signal: AbortSignal.timeout(5000) });
    let page;
    try { page = await read(); }
    catch (error) {
        if (url.origin !== defaultOrigin || error.cause?.code !== 'ECONNREFUSED') throw error;
        const args = windows ? ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', join(project, 'scripts/run.ps1')] :
            [join(project, 'scripts/run.sh')];
        const child = spawn(windows ? 'powershell.exe' : 'bash', args, { stdio: 'inherit', windowsHide: true });
        if ((await once(child, 'exit'))[0] !== 0) throw new Error('前端启动失败');
        page = await read();
    }
    if (!page.ok || !(await page.text()).includes(marker)) throw new Error('该地址未提供本工作区的一次性清理页面：' + url.origin);
}

// This function is embedded in the temporary same-origin page. Only the launched tab gets the ticket.
async function clearInBrowser(callback, name) {
    const ticket = location.hash.slice(1);
    history.replaceState(null, '', location.pathname);
    const report = async status => {
        const result = await fetch(callback + '/' + ticket + '/' + status, { method: 'POST', credentials: 'omit', referrerPolicy: 'no-referrer' });
        if (!result.ok) throw new Error('清理会话已失效');
        return result;
    };
    try {
        // Keep the response open so the CLI can detect a closed tab while deletion is blocked.
        const session = await report('start');
        const closed = session.text().catch(() => {});
        const exists = (await indexedDB.databases()).some(db => db.name === name);
        if (exists) await new Promise((done, fail) => {
            const request = indexedDB.deleteDatabase(name);
            request.onsuccess = done;
            request.onerror = () => fail(request.error);
            request.onblocked = () => {
                document.body.textContent = '录像库被占用，正在等待其他标签页释放。';
                void report('blocked').catch(() => {});
            };
        });
        await report(exists ? 'cleared' : 'empty');
        await closed;
        document.body.textContent = exists ? '录像已清空，可以关闭此页。' : '录像库已空，可以关闭此页。';
        window.close();
    } catch (error) {
        document.body.textContent = '清理失败：' + error.message;
        await report('error').catch(() => {});
    }
}

async function clear(origin, binary, profile, data) {
    const ticket = randomUUID();
    let session, startupTimeout;
    const { promise: result, resolve: finish } = Promise.withResolvers();
    const server = createServer((request, response) => {
        const [, key, status] = request.url.split('/');
        if (request.method !== 'POST' || request.headers.origin !== origin || key !== ticket ||
            !(session ? ['blocked','cleared','empty','error'] : ['start']).includes(status)) {
            response.writeHead(403).end();
            return;
        }
        response.writeHead(200, { 'access-control-allow-origin': origin, 'cache-control': 'no-store' });
        if (status === 'start') {
            clearTimeout(startupTimeout);
            session = response;
            response.once('close', () => finish('disconnected'));
            response.write('开始清理\n');
            return;
        }
        response.end();
        if (status === 'blocked') {
            console.log('录像库被占用，正在等待。请关闭占用录像库的其他游戏标签页。');
        } else finish(status);
    });
    const directory = join(project, 'build/run');
    await mkdir(directory, { recursive: true });
    const filename = 'clear-recordings-' + randomUUID() + '.html';
    const path = join(directory, filename);
    let written = false;
    try {
        server.listen(0, '127.0.0.1');
        await once(server, 'listening');
        const callback = 'http://127.0.0.1:' + server.address().port;
        const page = '<!doctype html><meta charset="utf-8"><title>清理本地录像</title><body>正在检查录像库…<script>(' +
            clearInBrowser.toString() + ')(' + JSON.stringify(callback) + ',' + JSON.stringify(database) + ')</script>';
        await writeFile(path, page, { flag: 'wx', mode: 0o600 });
        written = true;
        const url = new URL('/build/run/' + filename, origin);
        await servePage(url, callback);
        url.hash = ticket;
        startupTimeout = setTimeout(() => finish('timeout'), 90000);
        const edge = spawn(binary, ['--user-data-dir=' + data, '--profile-directory=' + profile, url.href],
            { detached: true, stdio: 'ignore', windowsHide: true });
        await once(edge, 'spawn');
        edge.unref();
        const status = await result;
        if (status === 'timeout') throw new Error('等待 Edge 打开清理页面超时。');
        if (status === 'disconnected') throw new Error('清理页面已断开，未收到清理结果。');
        if (status === 'error') throw new Error('Edge 未能清理录像库。');
        console.log(status === 'cleared' ? '录像已清空。' : '录像库已空。');
    } finally {
        clearTimeout(startupTimeout);
        session?.end();
        server.close();
        if (written) await unlink(path);
    }
}

async function main() {
    const { values } = parseArgs({ options: {
        'profile-directory': { type: 'string', default: 'Default' },
        'user-data-dir': { type: 'string' }, origin: { type: 'string', default: defaultOrigin },
    } });
    const profile = values['profile-directory'];
    if (!profile.trim() || /[\\/:*?"<>|\x00-\x1f]/.test(profile) || /^\.+$/.test(profile)) throw new Error('请指定 Edge 配置目录名，例如 Default 或 Profile 1。');
    const url = new URL(values.origin);
    if (url.href !== url.origin + '/' || url.protocol !== 'http:' || !['127.0.0.1','localhost','[::1]'].includes(url.hostname))
        throw new Error('请指定本机前端的 HTTP 源地址。');
    const { binary, data: standardData } = edgePaths();
    const data = resolve(values['user-data-dir'] ?? standardData);
    console.log('前端 ' + url.origin + '\nEdge 配置 ' + join(data, profile) + '\n录像数据库 ' + database);
    if (!await confirmed()) { console.log('已取消。'); return; }
    if (!existsSync(join(data, profile, 'Preferences'))) throw new Error('找不到此 Edge 配置，请核对 edge://version 中的配置文件路径。');
    await clear(url.origin, binary, profile, data);
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

/** Run the production runtime on an ephemeral loopback port via its existing fixture. */
export async function gameServer(t) {
    const binary = new URL('../../src_backend/build/release/bin/game_network_fixture' + (process.platform === 'win32' ? '.exe' : ''), import.meta.url);
    const child = spawn(fileURLToPath(binary), ['match'], {windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
    const exited = once(child, 'exit');
    exited.catch(() => {});
    const lines = createInterface({input: child.stdout})[Symbol.asyncIterator]();
    let diagnostics = '';
    child.stderr.on('data', chunk => { diagnostics = (diagnostics + chunk).slice(-4000); });
    async function next(event) {
        const line = await lines.next();
        if (line.done) throw new Error('Game server exited before ' + event + ' ' + diagnostics);
        if (!line.value.startsWith('LYCAN_TEST ')) throw new Error('Unexpected game fixture output');
        const data = JSON.parse(line.value.slice('LYCAN_TEST '.length));
        if (data.event !== event) throw new Error('Expected ' + event + ', received ' + data.event);
        return data;
    }
    t.after(async () => {
        if (child.exitCode !== null || !child.pid) return;
        child.stdin.end('{"op":"stop"}\n');
        const kill = setTimeout(() => child.kill(), 10000);
        try { await exited; } finally { clearTimeout(kill); }
    });
    const ready = await Promise.race([next('ready'), exited.then(() => { throw new Error('Game server stopped ' + diagnostics); })]);
    // The default step exceeds the longest built-in speech window.
    return {admin:ready.admin, url: 'ws://127.0.0.1:' + ready.ports[0] + '/ws/game', advance: async (ms = 220_000) => {
        child.stdin.write(JSON.stringify({op: 'advance', ms}) + '\n');
        await next('advanced');
    }};
}

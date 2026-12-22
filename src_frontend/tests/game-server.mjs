import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

// Capture all three IDs in the same render. Window numbers can repeat after a redeal.
export function readGameWindow(page) {
    return page.evaluate(() => {
        const phase = document.querySelector('.live-phase');
        if (!phase) return null;
        const {room,game} = phase.closest('.live-table').dataset;
        return {room,game,...phase.dataset};
    });
}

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
        if (data.event === 'error') throw new Error(data.message);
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
    async function advance({room,game,window}, ms = 220_000) {
        child.stdin.write(JSON.stringify({op:'advance', room_id:room, game_id:game, window_id:window, ms}) + '\n');
        const {applied} = await next('advanced');
        if (typeof applied !== 'boolean') throw new Error('Rebuild the backend test fixture for guarded clock steps');
        return applied;
    }
    async function advanceCurrent(page, expectedWindow) {
        const view = await readGameWindow(page);
        if (!view || view.window !== expectedWindow) return false;
        return advance(view);
    }
    return {admin:ready.admin, url: 'ws://127.0.0.1:' + ready.ports[0] + '/ws/game', advance, advanceCurrent};
}

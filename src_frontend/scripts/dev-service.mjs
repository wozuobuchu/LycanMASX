import { setTimeout as sleep } from 'node:timers/promises';
import { createWriteStream, appendFileSync } from 'node:fs';
import { Console } from 'node:console';

const host = '127.0.0.1', port = 5173;
const runtime = new URL('../build/run/' + (process.platform === 'win32' ? 'windows/' : 'unix/'), import.meta.url);

// A listening TCP socket does not guarantee that the Vite transform pipeline is responsive.
async function check() {
    const signal = AbortSignal.timeout(4000);
    for (const path of ['/', '/src/main.ts']) {
        const response = await fetch('http://' + host + ':' + port + path, { signal, redirect:'error' });
        const body = await response.text();
        const isEntry = path === '/' ? body.includes('/src/main.ts') :
            response.headers.get('content-type')?.includes('javascript') && body.trim().length > 0;
        if (!response.ok || !isEntry) {
            throw new Error(path + ' failed frontend verification (HTTP ' + response.status + ')');
        }
    }
}

if (process.argv[2] === '--check') {
    for (let attempt = 0; attempt < 2; attempt++) {
        try {
            await check();
            break;
        } catch (error) {
            appendFileSync(new URL('health.log', runtime), new Date().toISOString() + ' ' + (error.cause ?? error) + '\n');
            // Only two failed HTTP probes permit an automatic restart. A broken probe must leave the service alone.
            if (attempt === 1) process.exitCode = 20;
            else await sleep(350);
        }
    }
} else {
    // The launcher exits after startup. Keep logging independent of its output pipes.
    if (process.platform === 'win32') {
        globalThis.console = new Console(createWriteStream(new URL('stdout.log', runtime)),
            createWriteStream(new URL('stderr.log', runtime)));
    }
    try {
        const { createServer } = await import('vite');
        const server = await createServer({ server: {host, port, strictPort:true}, clearScreen:false });
        await server.listen();
        server.printUrls();
    } catch (error) {
        console.error(error);
        process.exitCode = 1;
    }
}

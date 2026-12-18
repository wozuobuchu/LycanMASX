import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--locked')) {
    throw new Error('Usage: download-env.sh [--locked]');
}

function pnpm(command) {
    // Only fixed commands reach the shell. Windows installs pnpm as a .cmd shim.
    const result = spawnSync('pnpm ' + command + ' --ignore-scripts', {
        shell: true, stdio: 'inherit', windowsHide: true,
        env: { ...process.env, NODE_ENV: 'development' },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('pnpm failed: ' + (result.signal ?? result.status));
}

if (args.length) {
    pnpm('install --frozen-lockfile --prod=false');
} else {
    const files = ['package.json', 'pnpm-lock.yaml'];
    const previous = files.map(file => readFileSync(file));
    try {
        pnpm('update --latest');
        const manifest = JSON.parse(readFileSync('package.json', 'utf8'));
        for (const name of Object.keys({ ...manifest.dependencies, ...manifest.devDependencies })) {
            const { version } = JSON.parse(readFileSync('node_modules/' + name + '/package.json', 'utf8'));
            if (!/^\d+\.\d+\.\d+(?:\+.*)?$/.test(version)) {
                throw new Error('Expected a stable release of ' + name + ', got ' + version);
            }
        }
    } catch (error) {
        files.forEach((file, i) => writeFileSync(file, previous[i]));
        console.error('Dependency update failed. Run download-env with -Locked (PowerShell) or --locked (Bash) to restore.');
        throw error;
    }
}

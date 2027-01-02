import { spawnSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

process.chdir(fileURLToPath(new URL('../', import.meta.url)));
const args = process.argv.slice(2);
if (args.length && (args.length !== 1 || args[0] !== '--locked')) {
    throw new Error('Usage: download-env.sh [--locked]');
}

// Windows uses .cmd shims. Only fixed commands and an exact pnpm version reach the shell.
const options = { shell: true, windowsHide: true, env: { ...process.env, NODE_ENV: 'development' } };

function resolvePnpm() {
    const { packageManager } = JSON.parse(readFileSync('package.json', 'utf8'));
    if (typeof packageManager !== 'string' || !/^pnpm@\d+\.\d+\.\d+$/.test(packageManager)) {
        throw new Error('Expected an exact pnpm version in package.json#packageManager.');
    }

    const tools = 'build/dependencies/tools';
    const local = join(tools, 'node_modules', '.bin', 'pnpm');
    // Corepack and pnpm can download the requested version even for --version.
    // Probe the installed tool without letting it switch versions or go online.
    const probeEnv = {
        ...options.env,
        COREPACK_ENABLE_PROJECT_SPEC: '0',
        COREPACK_ENABLE_NETWORK: '0',
        pnpm_config_pm_on_fail: 'ignore',
        npm_config_manage_package_manager_versions: 'false',
    };
    for (const command of [local, 'pnpm']) {
        const probe = spawnSync(command + ' --version', { ...options, env: probeEnv, encoding: 'utf8' });
        if (probe.status === 0 && 'pnpm@' + probe.stdout.trim() === packageManager) return command;
    }

    console.log(`Installing ${packageManager} in ${tools} with npm...`);
    const install = spawnSync(`npm install --prefix=${tools} --cache=build/dependencies/npm-cache ` +
        `--ignore-scripts --no-save --no-package-lock --no-audit --no-fund ${packageManager}`,
        { ...options, stdio: 'inherit' });
    if (install.status !== 0) {
        console.error(`Could not install ${packageManager}. Check that npm is available and can reach its registry.`);
        process.exit(1);
    }
    return local;
}

// A bootstrap failure leaves the project dependencies untouched.
const executable = resolvePnpm();

function pnpm(command) {
    const result = spawnSync(executable + ' ' + command + ' --ignore-scripts', { ...options, stdio: 'inherit' });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error('pnpm failed: ' + (result.signal ?? result.status));
}

if (args.length) {
    // Deleting build/ drops the virtual store but leaves pnpm's workspace state in node_modules.
    pnpm('install --frozen-lockfile --prod=false --no-optimistic-repeat-install');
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

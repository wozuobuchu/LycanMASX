import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig, loadEnv } from 'vite';
import { requestSettings } from './request-settings.mjs';
import { imagetools } from 'vite-imagetools';
import { catalogInputs, generateCatalog } from './scripts/catalog.mjs';
import { catalogDevPlugin } from './scripts/catalog-dev.mjs';

export default defineConfig(({mode}) => ({
    define: { __GAME_REQUEST_SETTINGS__: JSON.stringify(requestSettings(loadEnv(mode, process.cwd(), 'VITE_GAME_REQUEST_'))) },
    plugins: [
        catalogDevPlugin(catalogInputs, generateCatalog),
        {
            // Give the lazy AI imports their own module IDs. Tree shaking can then keep
            // prompt-only exports out of the lobby even though each locale has one source.
            name: 'split-ai-prompts',
            apply: 'build',
            enforce: 'pre',
            async resolveId(source, importer) {
                if (!importer?.endsWith('/i18n/prompts.ts') || !source.startsWith('./locales/')) return;
                const locale = await this.resolve(source, importer, {skipSelf:true});
                if (locale) return locale.id + '?prompts';
            },
        },
        svelte(),
        imagetools({
            include: /\/assets\/roles\/[^?]+\.(?:png|webp)\?w=/,
            cache: { dir: 'build/dependencies/portrait-cache' },
        }),
    ],
    cacheDir: 'build/dependencies/vite-cache',
    server: {
        fs: {
            // This option replaces Vite's default deny list.
            deny: ['.env', '.env.*', '*.{crt,pem,key,p12,pfx,cer,der}', '.npmrc', '.yarnrc.yml', '**/.git/**', '**/apikey/**'],
        },
        watch: { ignored: ['**/build/**', '**/apikey/**'] },
    },
    worker: { format: 'es' },
    build: {
        outDir: 'build/dist',
        emptyOutDir: true,
        rolldownOptions: {
            output: {
                // Preload the UI dictionaries together, keeping the ?prompts modules lazy.
                codeSplitting: {
                    groups: [
                        { name: 'ui-locales', test: /\/i18n\/locales\/[^/]+\.ts$/ },
                        { name: 'app', tags: ['$initial'] },
                    ],
                },
            },
        },
    },
}));

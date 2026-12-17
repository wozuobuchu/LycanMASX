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
    },
}));

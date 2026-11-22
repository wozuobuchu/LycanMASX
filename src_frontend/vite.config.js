import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
    plugins: [svelte()],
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
});

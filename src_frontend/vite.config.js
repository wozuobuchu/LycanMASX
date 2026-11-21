import { svelte } from '@sveltejs/vite-plugin-svelte';
import { defineConfig } from 'vite';

export default defineConfig({
    plugins: [svelte()],
    cacheDir: 'build/dependencies/vite-cache',
    server: {
        watch: { ignored: ['**/build/**'] },
    },
    build: {
        outDir: 'build/dist',
        emptyOutDir: true,
    },
});

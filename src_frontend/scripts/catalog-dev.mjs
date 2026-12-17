import { resolve } from 'node:path';

/** Regenerate the offline catalog at dev startup and when its non-module inputs change. */
export function catalogDevPlugin(inputs, generate) {
    return {
        name: 'game-catalog',
        apply: 'serve',
        config(_config, {isPreview}) {
            // Validation can fail halfway through an edit. Fail before Vite installs watchers and exit handlers.
            if (!isPreview) generate();
        },
        configureServer(server) {
            const restart = file => {
                if (inputs.includes(resolve(file))) void server.restart();
            };
            server.watcher.add(inputs);
            server.watcher.on('change', restart);
            // A replacement via rename may arrive as unlink followed by add.
            server.watcher.on('add', restart);
        },
    };
}

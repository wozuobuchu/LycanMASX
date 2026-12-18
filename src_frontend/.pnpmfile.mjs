export const hooks = {
    readPackage(pkg) {
        // This release needs the legacy JS compiler API. A peer would resolve to the project's TS 7.0.
        if (pkg.name === 'svelte-check' && pkg.version === '4.8.1') {
            delete pkg.peerDependencies.typescript;
            pkg.dependencies.typescript = '^6.0.3';
        }
        return pkg;
    },
};

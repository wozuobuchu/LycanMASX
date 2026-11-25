export function requestSettings(env) {
    function integer(name, fallback, minimum) {
        const raw = env[name];
        if (raw === undefined) return fallback;
        const value = Number(raw);
        if (!/^\d+$/.test(raw) || !Number.isSafeInteger(value) || value < minimum || value > 2147483647) {
            throw new Error(name + ' must be an integer between ' + minimum + ' and 2147483647');
        }
        return value;
    }
    return {
        timeout: integer('VITE_GAME_REQUEST_TIMEOUT_MS', 5000, 1),
        retries: integer('VITE_GAME_REQUEST_MAX_RETRIES', 2, 0),
    };
}

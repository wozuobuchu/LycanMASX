/** Backoff and deadline belong to one login. Reset cancels the outstanding timer. */
export class Reconnect {
    private timer?:ReturnType<typeof setTimeout>;
    private attempts = 0;
    private lostAt = 0;

    reset() {
        clearTimeout(this.timer);
        this.attempts = this.lostAt = 0;
    }

    schedule(retry:()=>void, expired:()=>void) {
        this.lostAt ||= Date.now();
        const delay = Math.min(8000, 1000 * 2 ** this.attempts) + Math.random() * 150;
        if (this.attempts >= 7 || Date.now() + delay - this.lostAt >= 60000) {
            expired();
            return;
        }
        this.timer = setTimeout(() => {
            if (Date.now() - this.lostAt < 60000) retry();
            else expired();
        }, delay);
        return ++this.attempts;
    }
}

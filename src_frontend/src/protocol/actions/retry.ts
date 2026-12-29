import type { GameClient } from '../client.ts';

type Timer = ReturnType<typeof setTimeout>;

/** The retry budget covers one execution. Its deadline also bounds the subsequent wait for evidence. */
export class RetryRound {
    private readonly client:Pick<GameClient,'feed'|'settings'>;
    private readonly expire:(rejected:boolean) => void;
    private retries = 0;
    private delay = 1000;
    private timer?:Timer;
    private probe?:{timer:Timer; deadline:number; rejected:boolean};

    constructor(client:Pick<GameClient,'feed'|'settings'>, expire:(rejected:boolean) => void) {
        this.client = client;
        this.expire = expire;
    }

    /** A duplicate only needs a read. Other failures spend one immediate replay opportunity. */
    afterSend(code:string, missing = code === 'timeout') {
        const wait = code !== 'duplicate_action' && this.retries++ >= this.client.settings.retries;
        this.watchDeadline(!missing && (code === 'busy' || code === 'timeout'));
        return wait;
    }

    backoff() {
        return new Promise<void>(resolve => {
            this.timer = setTimeout(() => {
                this.delay = Math.min(8000,this.delay*2);
                this.retries = 0;
                resolve();
            },this.delay);
        });
    }

    /** A send or snapshot read may outlast the command window. Re-read the calibrated deadline on wake. */
    watchDeadline(rejected:boolean) {
        this.stopProbe();
        const deadline = this.client.feed?.deadline;
        if (deadline == null) return;
        const remaining = deadline - performance.now();
        if (remaining <= 0) { this.expire(rejected); return; }
        const timer = setTimeout(() => {
            if (this.probe?.timer === timer) this.watchDeadline(rejected);
        },Math.ceil(remaining));
        this.probe = {timer,deadline,rejected};
    }

    recalibrate() {
        if (this.probe && this.client.feed?.deadline !== this.probe.deadline) this.watchDeadline(this.probe.rejected);
    }

    /** A late server rejection applies only while probing that send. */
    rejected() {
        if (this.probe) this.watchDeadline(true);
    }

    stopProbe() {
        clearTimeout(this.probe?.timer);
        this.probe = undefined;
    }

    cancel() {
        clearTimeout(this.timer);
        this.stopProbe();
    }
}

/** Grace follows the pending speech even when the transport round has already ended. */
export class SpeechGrace {
    private started?:number;
    private timer?:Timer;

    wait(deadline:number|null|undefined, timeout:number, wake:() => void) {
        const now = performance.now();
        const started = this.started ?? now;
        // Give the echo one transport timeout, leaving half of a short window for the handoff.
        const until = started + Math.min(timeout,((deadline ?? Infinity)-started)/2);
        if (!(now < until)) return false;
        this.started = started;
        clearTimeout(this.timer);
        this.timer = setTimeout(wake,Math.ceil(until-now));
        return true;
    }

    cancel() {
        clearTimeout(this.timer);
        this.started = undefined;
    }
}

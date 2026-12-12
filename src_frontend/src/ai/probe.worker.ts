import { decide, probe } from './model.ts';
import type { DecisionRequest, ProbeRequest } from './providers.ts';
import { canDispatch, type RequestBudget } from './budget.ts';

self.onmessage = async (event: MessageEvent<ProbeRequest | (DecisionRequest & {scheduled?:boolean})>) => {
    const request = event.data;
    if (!('kind' in request)) { self.postMessage(await probe(request)); return; }
    // Ask at the fetch boundary so cancelled queue entries and adapter imports cost no window budget.
    const authorize = request.scheduled ? () => new Promise<void>(resolve => {
        let calibrated:number | undefined;
        self.onmessage = ({data}: MessageEvent<{calibration:true;deadline:number}|{dispatch?:true;checkDispatch?:true;budget:RequestBudget;deadline:number}>) => {
            if ('calibration' in data) { calibrated = data.deadline; return; }
            const remaining = (calibrated ?? data.deadline) - (performance.timeOrigin+performance.now());
            if (!canDispatch(data.budget,remaining)) { self.onmessage = null; self.postMessage({dispatchExpired:true}); return; }
            if (!data.dispatch) return;
            self.onmessage = null;
            self.postMessage({dispatched:true});
            resolve();
        };
        self.postMessage({ready:true});
    }) : undefined;
    self.postMessage(await decide(request, authorize));
};

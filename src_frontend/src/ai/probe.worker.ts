import { decide, probe } from './model.ts';
import type { DecisionRequest, ProbeRequest } from './providers.ts';

self.onmessage = async (event: MessageEvent<ProbeRequest | (DecisionRequest & {scheduled?:boolean})>) => {
    const request = event.data;
    if (!('kind' in request)) { self.postMessage(await probe(request)); return; }
    // Ask at the fetch boundary so cancelled queue entries and adapter imports cost no window budget.
    const authorize = request.scheduled ? () => new Promise<void>(resolve => {
        let calibrated:number | undefined;
        self.onmessage = ({data}: MessageEvent<{calibration:true;deadline:number}|{dispatch:true;deadline:number}|{checkDispatch:true}>) => {
            if ('calibration' in data) { calibrated = data.deadline; return; }
            const sentAt = performance.timeOrigin+performance.now();
            if ('checkDispatch' in data || (calibrated ?? data.deadline) <= sentAt) {
                self.onmessage = null;
                self.postMessage({dispatchExpired:true});
                return;
            }
            // The page may reach the cutoff before it receives our dispatch confirmation.
            self.onmessage = ({data}) => { if (data.checkDispatch) self.close(); };
            self.postMessage({dispatched:true,sentAt});
            resolve();
        };
        self.postMessage({ready:true});
    }) : undefined;
    self.postMessage(await decide(request, authorize));
};

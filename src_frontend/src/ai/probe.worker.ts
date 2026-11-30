import { decide, probe } from './model.ts';
import type { DecisionRequest, ProbeRequest } from './providers.ts';

self.onmessage = async (event: MessageEvent<ProbeRequest | DecisionRequest>) => {
    const request = event.data;
    self.postMessage('kind' in request ? await decide(request) : await probe(request));
};

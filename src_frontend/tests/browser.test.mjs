import { availableParallelism } from 'node:os';
import { describe } from 'node:test';
import { shareReleaseBrowser } from './release-browser.mjs';

// The navigation and language matrices are the longest jobs. Start both groups early.
const concurrency=Math.min(4,Math.max(1,Math.floor(availableParallelism()/2)));
await describe('Release UI',{concurrency},async ()=>{
    shareReleaseBrowser();
    await import('./browser/navigation.mjs');
    await import('./browser/languages.mjs');
    await import('./browser/cover.mjs');
    await import('./browser/guide.mjs');
    await import('./browser/table.mjs');
    await import('./guide-v44.test.mjs');
});

import {beforeEach,describe} from 'node:test';
import {availableParallelism} from 'node:os';
import {shareReleaseBrowser} from '../tests/release-browser.mjs';

const suites = {
    all: ['match','ai-boards','ai-dialogue','ai','protocol','recovery','room'],
    boards: ['ai-boards'],
    matches: ['match'],
    recovery: ['recovery'],
};
const suite = process.argv[2] ?? 'all';
if (!Object.hasOwn(suites,suite)) throw new Error('Unknown game suite: '+suite);
// Leave capacity for the game servers, renderer processes and each seat's dedicated Worker.
const concurrency = Number(process.env.LYCAN_TEST_CONCURRENCY ?? Math.min(8,Math.max(1,Math.floor(availableParallelism()/2))));
if (!Number.isSafeInteger(concurrency) || concurrency < 1)
    throw new Error('LYCAN_TEST_CONCURRENCY must be a positive integer');

// Register individual cases in one queue. A long file must not occupy just one worker.
let ran = false;
await describe('Game integration · '+suite+' · concurrency '+concurrency, {concurrency}, async () => {
    beforeEach(() => { ran = true; });
    shareReleaseBrowser();
    for (const file of suites[suite]) await import('../tests/game-'+file+'.test.mjs');
});
// A name filter can skip the entire suite, including its hooks.
if (!ran && !process.exitCode) {
    console.error('No game integration tests ran.');
    process.exitCode = 1;
}

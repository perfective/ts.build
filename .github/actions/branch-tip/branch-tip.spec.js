import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { branchTip } from './branch-tip.js';

describe('branchTip', () => {
    for (const [tip, current] of [
        ['abc', 'true'],
        ['def', 'false'],
    ]) {
        it(`sets current to ${current} when the tip is ${tip}`, async () => {
            const io = fakeIo({ token: 'job', repository: 'o/r', number: '5', sha: 'abc' });
            const github = fakeGitHub({ 'GET /repos/o/r/pulls/5': { head: { sha: tip } } });

            await branchTip(io, { client: () => github });

            assert.deepEqual(io.outputs, { current });
            assert.deepEqual(
                io.lines,
                current === 'true'
                    ? []
                    : ['::notice::The branch moved from abc to def, so this run does not review it.'],
            );
        });
    }
});

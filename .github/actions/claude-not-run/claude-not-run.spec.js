import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { claudeNotRun } from './claude-not-run.js';

describe('claudeNotRun', () => {
    const routes = { 'POST /repos/o/r/issues/4/comments': {}, 'POST /repos/o/r/issues/4/labels': {} };

    it('comments, adds the label, and fails', async () => {
        const github = fakeGitHub(routes);
        const io = fakeIo({
            token: 'job',
            repository: 'o/r',
            number: '4',
            body: 'Claude did not run.\n\nCheck the log.',
            label: 'help wanted',
        });

        await assert.rejects(claudeNotRun(io, { client: () => github }), {
            message: 'Claude did not run. See the workflow log of the Claude step.',
        });
        assert.deepEqual(github.calls, [
            {
                method: 'POST',
                path: '/repos/o/r/issues/4/comments',
                payload: { body: 'Claude did not run.\n\nCheck the log.\n' },
            },
            { method: 'POST', path: '/repos/o/r/issues/4/labels', payload: { labels: ['help wanted'] } },
        ]);
    });

    it('adds no label without one', async () => {
        const github = fakeGitHub(routes);

        await assert.rejects(
            claudeNotRun(fakeIo({ token: 'job', repository: 'o/r', number: '4', body: 'x' }), { client: () => github }),
        );
        assert.deepEqual(github.writes, ['POST /repos/o/r/issues/4/comments']);
    });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo, httpError } from '../lib/testing.js';
import { supersedeReviews } from './supersede-reviews.js';

const list =
    'PAGES /repos/o/r/actions/workflows/dependency-review.yaml/runs?event=pull_request&branch=renovate%2Fprettier-3.x&per_page=100';

/**
 * @param {number} id
 * @param {string} status
 * @param {number[]} [prs]
 */
function run(id, status, prs = [5]) {
    return { id, status, pull_requests: prs.map(number => ({ number })) };
}

/**
 * @param {Record<string, any>} routes
 */
async function supersede(routes) {
    const io = fakeIo({
        'token': 'job',
        'repository': 'o/r',
        'branch': 'renovate/prettier-3.x',
        'number': '5',
        'run-id': '100',
    });
    const github = fakeGitHub(routes);
    /** @type {number[]} */
    const sleeps = [];
    /** @type {Error | null} */
    let error = null;
    try {
        await supersedeReviews(io, { client: () => github, sleep: async ms => sleeps.push(ms) });
    } catch (caught) {
        error = /** @type {Error} */ (caught);
    }
    return { io, github, sleeps, error };
}

describe('supersedeReviews', () => {
    it('cancels the older unfinished runs of the PR', async () => {
        const { io, github, error } = await supersede({
            [list]: [
                {
                    workflow_runs: [
                        run(90, 'queued'),
                        run(91, 'completed'),
                        run(101, 'queued'),
                        run(92, 'in_progress', [6]),
                    ],
                },
                { workflow_runs: [run(93, 'waiting'), { id: 94, status: 'queued', pull_requests: null }] },
            ],
            'POST /repos/o/r/actions/runs/90/cancel': {},
            'POST /repos/o/r/actions/runs/93/cancel': {},
        });

        assert.equal(error, null);
        assert.deepEqual(github.writes, [
            'POST /repos/o/r/actions/runs/90/cancel',
            'POST /repos/o/r/actions/runs/93/cancel',
        ]);
        assert.deepEqual(io.lines, ['Canceled the older review run 90.', 'Canceled the older review run 93.']);
    });

    it('accepts a run that completed before the cancel', async () => {
        const { io, error } = await supersede({
            [list]: [{ workflow_runs: [run(90, 'queued')] }],
            'POST /repos/o/r/actions/runs/90/cancel': () => httpError(409),
            'GET /repos/o/r/actions/runs/90': { status: 'completed' },
        });

        assert.equal(error, null);
        assert.deepEqual(io.lines, ['The older review run 90 is complete.']);
    });

    it('retries a refused cancel and then fails', async () => {
        let cancels = 0;
        const { io, sleeps, error } = await supersede({
            [list]: [{ workflow_runs: [run(90, 'queued')] }],
            'POST /repos/o/r/actions/runs/90/cancel': () => {
                cancels++;
                return httpError(500);
            },
            'GET /repos/o/r/actions/runs/90': () => (cancels === 1 ? httpError(500) : { status: 'in_progress' }),
        });

        assert.equal(error?.message, 'The older review run 90 is still active, and it could not be canceled.');
        assert.deepEqual(sleeps, [10_000, 10_000, 10_000]);
        assert.deepEqual(io.lines, [
            'Could not cancel run 90 (status unknown, attempt 1).',
            'Could not cancel run 90 (status in_progress, attempt 2).',
            'Could not cancel run 90 (status in_progress, attempt 3).',
        ]);
    });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { failure, publishPrCheck } from './publish-pr-check.js';

const openPrs = 'PAGES /repos/o/r/pulls?state=open&head=o%3Apublish-v1.2.0&per_page=100';
const closedPrs = 'PAGES /repos/o/r/pulls?state=closed&head=o%3Apublish-v1.2.0&per_page=100';
const url = (/** @type {number} */ number) => `https://github.com/o/r/pull/${number}`;
const retry = 'To retry, remove and add the `claude` label on the release issue.';
const continues = 'The run continues on the `publish-v1.2.0` branch if it exists.';

/**
 * @param {number} number
 * @param {object} [options]
 * @param {string} [options.base]
 * @param {string} [options.state]
 * @param {string | null} [options.merged]
 */
function pr(number, { base = 'main', state = 'open', merged = null } = {}) {
    return {
        number,
        state,
        html_url: url(number),
        head: { ref: 'publish-v1.2.0', repo: { full_name: 'o/r' } },
        base: { ref: base },
        merged_at: merged,
    };
}

/**
 * The comments that the check posted on #3.
 * @param {ReturnType<typeof fakeGitHub>} github
 */
function comments(github) {
    return github.calls
        .filter(call => call.method === 'POST')
        .map(call => /** @type {{ body: string }} */ (call.payload).body);
}

/**
 * @param {Record<string, string>} inputs
 * @param {Record<string, any>} routes
 */
async function check(inputs, routes) {
    const io = fakeIo({
        'token': 'job',
        'repository': 'o/r',
        'number': '3',
        'version': '1.2.0',
        'branch': 'publish-v1.2.0',
        'backport': 'v1.2.x',
        'run-url': 'RUN',
        'selected': '',
        'claude-step': 'success',
        'claude-conclusion': 'success',
        ...inputs,
    });
    const github = fakeGitHub({
        [closedPrs]: [[pr(1, { state: 'closed' })]],
        'POST /repos/o/r/issues/3/comments': {},
        ...routes,
    });
    /** @type {Error | null} */
    let error = null;
    try {
        await publishPrCheck(io, { client: () => github });
    } catch (caught) {
        error = /** @type {Error} */ (caught);
    }
    return { io, github, error };
}

describe('failure', () => {
    const run = {
        claude: false,
        step: 'failure',
        conclusion: '',
        version: '1.2.0',
        runUrl: 'RUN',
        branch: 'publish-v1.2.0',
    };

    it('names the reason by the result of the Claude step', () => {
        assert.deepEqual(failure({ ...run, claude: true, step: 'success', conclusion: 'success' }), {
            status: 'The Publish PR for v1.2.0 is not open (RUN).',
            check: 'Check the Claude step in the log.',
            error: 'No open Publish PR from publish-v1.2.0.',
        });
        assert.deepEqual(failure({ ...run, step: 'skipped' }), {
            status: 'Claude did not run for the Publish PR of v1.2.0 (RUN).',
            check: 'Check the failed step in the log.',
            error: 'Claude did not run: an earlier step failed.',
        });
        assert.deepEqual(failure({ ...run, step: 'success' }), {
            status: 'Claude did not run for the Publish PR of v1.2.0 (RUN).',
            check: 'Check the Claude step in the log.',
            error: 'Claude did not run: the Claude step succeeded without a conclusion.',
        });
        assert.equal(failure(run).error, 'The Claude step did not succeed (Claude step: failure, conclusion: none).');
        assert.equal(
            failure({ ...run, conclusion: 'failure' }).error,
            'The Claude step did not succeed (Claude step: failure, conclusion: failure).',
        );
        assert.equal(failure(run).status, 'The Claude step failed for the Publish PR of v1.2.0 (RUN).');
    });
});

describe('publishPrCheck', () => {
    it('passes with the only open Publish PR when Claude succeeded', async () => {
        const { io, github, error } = await check({}, { [openPrs]: [[pr(5, { base: 'v1.2.x' })]] });

        assert.equal(error, null);
        assert.deepEqual(io.lines, [`::notice::Publish PR: ${url(5)}`]);
        assert.deepEqual(comments(github), []);
    });

    it('passes with the selected open PR', async () => {
        const { io, error } = await check({ selected: '7' }, { 'GET /repos/o/r/pulls/7': pr(7) });

        assert.equal(error, null);
        assert.deepEqual(io.lines, [`::notice::Publish PR: ${url(7)}`]);
    });

    it('stops on a selected PR that was merged or retargeted', async () => {
        assert.equal(
            (
                await check(
                    { selected: '7' },
                    { 'GET /repos/o/r/pulls/7': pr(7, { state: 'closed', merged: '2026-12-01T00:00:00Z' }) },
                )
            ).error?.message,
            'PR #7 was merged while the job ran. Check that it has every fix.',
        );
        assert.equal(
            (await check({ selected: '7' }, { 'GET /repos/o/r/pulls/7': pr(7, { base: 'develop' }) })).error?.message,
            'PR #7 now goes into develop, not into main or v1.2.x.',
        );
    });

    it('stops on a Publish PR that was opened and merged in this run', async () => {
        const { github, error } = await check(
            { selected: '7' },
            {
                'GET /repos/o/r/pulls/7': pr(7, { state: 'closed' }),
                [closedPrs]: [[pr(7, { state: 'closed' }), pr(8, { state: 'closed', merged: '2026-12-01T00:00:00Z' })]],
            },
        );

        assert.equal(error?.message, 'PR #8 was merged while the job ran. Check that it has every fix.');
        assert.deepEqual(comments(github), []);
    });

    it('comments when no Publish PR is open or more than one is', async () => {
        for (const open of [[], [pr(5), pr(6)], [pr(5, { base: 'develop' })]]) {
            const { github, error } = await check({}, { [openPrs]: [open] });

            assert.equal(error?.message, 'No open Publish PR from publish-v1.2.0.');
            assert.deepEqual(comments(github), [
                `The Publish PR for v1.2.0 is not open (RUN).\n\nCheck the Claude step in the log.\n${retry} ${continues}`,
            ]);
        }
    });

    it('comments that the open Publish PR may not have the full result of a failed run', async () => {
        const { github, error } = await check(
            { 'claude-step': 'failure', 'claude-conclusion': '' },
            { [openPrs]: [[pr(5)]] },
        );

        assert.equal(error?.message, 'The Claude step did not succeed (Claude step: failure, conclusion: none).');
        assert.deepEqual(comments(github), [
            `The Claude step failed for the Publish PR of v1.2.0 (RUN). The open Publish PR ${url(5)} may not have the full result of this run.\n\n`
                + 'Check the Claude step in the log.\n'
                + `${retry} You can also repeat the request on that PR. ${continues}`,
        ]);
    });
});

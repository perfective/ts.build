import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo, httpError } from '../lib/testing.js';
import { issueWindow, publishRelease } from './publish-release.js';

const permission = 'GET /repos/o/r/collaborators/m/permission';

/**
 * @param {Record<string, string>} inputs
 * @param {Record<string, any>} routes
 */
async function release(inputs, routes) {
    const io = fakeIo({
        'token': 'job',
        'repository': 'o/r',
        'number': '7',
        'sender': 'm',
        'package-name': '@perfective/build',
        ...inputs,
    });
    const github = fakeGitHub({ [permission]: { permission: 'write' }, ...routes });
    /** @type {Error | null} */
    let error = null;
    try {
        await publishRelease(io, { client: () => github });
    } catch (caught) {
        error = /** @type {Error} */ (caught);
    }
    return { io, error };
}

/**
 * @param {string} ref
 * @param {object} [options]
 * @param {string | null} [options.repo]
 * @param {string} [options.state]
 */
function pull(ref, { repo = 'o/r', state = 'open' } = {}) {
    return { state, head: { ref, repo: repo === null ? null : { full_name: repo } } };
}

describe('publishRelease', () => {
    it('reads the version of a release issue', async () => {
        const { io, error } = await release({ event: 'issues', title: 'Release @perfective/build v1.2.0-rc.1' }, {});

        assert.equal(error, null);
        assert.deepEqual(io.outputs, { version: '1.2.0-rc.1', branch: 'publish-v1.2.0-rc.1', issue: '7' });
    });

    it('rejects a release issue title without a version', async () => {
        for (const title of [
            'Release @perfective/build v1.2',
            'Release other v1.2.0',
            '',
            // The title is not trimmed, as in the shell step.
            'Release @perfective/build v1.2.0 ',
            'Release @perfective/build v1.2.0\t',
        ]) {
            const { error } = await release({ event: 'issues', title }, {});

            assert.equal(error?.message, 'The title must be "Release @perfective/build vX.Y.Z".');
        }
    });

    it('rejects a sender without write access', async () => {
        const { error } = await release(
            { event: 'issues', title: 'Release @perfective/build v1.2.0' },
            { [permission]: () => httpError(404) },
        );

        assert.equal(error?.message, 'm has no write access, so the request does not start a run.');
    });

    it('reads the version of a Publish PR and finds its open release issue', async () => {
        const { io } = await release(
            { event: 'issue_comment', title: 'Publish v1.2.0' },
            {
                'GET /repos/o/r/pulls/7': pull('publish-v1.2.0'),
                'PAGES /repos/o/r/issues?state=open&sort=created&direction=desc&per_page=100': [
                    [
                        { number: 9, title: 'Release @perfective/build v1.2.0' },
                        { number: 4, title: 'Release @perfective/build v1.2.0' },
                        { number: 3, title: 'Release @perfective/build v1.2.0', pull_request: {} },
                        { number: 2, title: 'Release @perfective/build v1.1.0' },
                    ],
                ],
            },
        );

        assert.deepEqual(io.outputs, { version: '1.2.0', branch: 'publish-v1.2.0', issue: '4' });
    });

    it('finds the release issue among the 200 newest open issues only', async () => {
        const newer = Array.from({ length: issueWindow - 1 }, (_, index) => ({
            number: 1000 - index,
            title: `Task ${index}`,
        }));
        const title = 'Release @perfective/build v1.2.0';
        const route = 'PAGES /repos/o/r/issues?state=open&sort=created&direction=desc&per_page=100';
        // The pull requests do not count toward the 200 issues.
        const pulls = [{ number: 2000, title, pull_request: {} }];
        const inside = await release(
            { event: 'issue_comment' },
            {
                'GET /repos/o/r/pulls/7': pull('publish-v1.2.0'),
                // The reads stop at 200 issues: a failed later page does not matter.
                [route]: [[...pulls, ...newer, { number: 20, title }], new Error('page 2')],
            },
        );
        const outside = await release(
            { event: 'issue_comment' },
            {
                'GET /repos/o/r/pulls/7': pull('publish-v1.2.0'),
                [route]: [
                    [...pulls, ...newer, { number: 21, title: 'Other' }, { number: 5, title }],
                    new Error('page 2'),
                ],
            },
        );

        assert.equal(inside.io.outputs.issue, '20');
        assert.equal(outside.io.outputs.issue, '');
    });

    it('reads the next page until it has 200 issues', async () => {
        const route = 'PAGES /repos/o/r/issues?state=open&sort=created&direction=desc&per_page=100';
        const title = 'Release @perfective/build v1.2.0';
        /** @type {(from: number, count: number) => object[]} */
        const tasks = (from, count) =>
            Array.from({ length: count }, (_, index) => ({ number: from - index, title: `Task ${index}` }));
        const pulls = Array.from({ length: 100 }, (_, index) => ({ number: 3000 + index, title, pull_request: {} }));
        const { io, error } = await release(
            { event: 'issue_comment' },
            {
                'GET /repos/o/r/pulls/7': pull('publish-v1.2.0'),
                [route]: [pulls, tasks(1000, 100), [...tasks(800, 99), { number: 9, title }], new Error('page 4')],
            },
        );

        assert.equal(error, null);
        assert.equal(io.outputs.issue, '9');
    });

    it('finds no release issue', async () => {
        const { io } = await release(
            { event: 'issue_comment' },
            {
                'GET /repos/o/r/pulls/7': pull('publish-v1.2.0'),
                'PAGES /repos/o/r/issues?state=open&sort=created&direction=desc&per_page=100': [[]],
            },
        );

        assert.equal(io.outputs.issue, '');
    });

    it('ends without a version for a PR that is not a Publish PR', async () => {
        for (const answer of [
            pull('feature/issue-3-x'),
            pull('publish-v1.2.0', { repo: 'fork/r' }),
            pull('publish-v1.2.0', { repo: null }),
            pull('publish-v1.2'),
        ]) {
            const { io, error } = await release({ event: 'issue_comment' }, { 'GET /repos/o/r/pulls/7': answer });

            assert.equal(error, null);
            assert.deepEqual(io.outputs, {});
            assert.deepEqual(io.lines, ['::notice::PR #7 is not a Publish PR (a publish-vX.Y.Z branch in o/r).']);
        }
    });

    it('rejects a closed Publish PR', async () => {
        const { error } = await release(
            { event: 'issue_comment' },
            { 'GET /repos/o/r/pulls/7': pull('publish-v1.2.0', { state: 'closed' }) },
        );

        assert.equal(error?.message, 'PR #7 is not open.');
    });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo, httpError } from '../lib/testing.js';
import { publishPrState } from './publish-pr-state.js';

const openPrs = 'PAGES /repos/o/r/pulls?state=open&head=o%3Apublish-v1.2.0&per_page=100';
const closedPrs = 'PAGES /repos/o/r/pulls?state=closed&head=o%3Apublish-v1.2.0&per_page=100';

/**
 * @param {number} number
 * @param {string} [base]
 * @param {string | null} [merged]
 */
function pr(number, base = 'main', merged = null) {
    return {
        number,
        html_url: '',
        head: { ref: 'publish-v1.2.0', repo: { full_name: 'o/r' } },
        base: { ref: base },
        merged_at: merged,
    };
}

const issueRoutes = {
    'GET /repos/o/r/collaborators/m/permission': { permission: 'admin' },
    'GET /repos/o/r/issues/3': {
        state: 'open',
        title: 'Release @perfective/build v1.2.0',
        labels: [{ name: 'claude' }],
    },
    'PAGES /repos/o/r/issues/3/timeline?per_page=100': [
        [
            { event: 'labeled', label: { name: 'claude' }, actor: { login: 'other' } },
            { event: 'commented' },
            { event: 'labeled', label: { name: 'release' }, actor: { login: 'other' } },
            { event: 'labeled', label: { name: 'claude' }, actor: { login: 'm' } },
        ],
    ],
    'GET /repos/o/r/git/ref/tags/v1.2.0': () => httpError(404),
    [closedPrs]: [[pr(1)]],
    'GET /repos/o/r/git/ref/heads/publish-v1.2.0': () => httpError(404),
};

const commentRoutes = {
    ...issueRoutes,
    'GET /repos/o/r/pulls/7': {
        state: 'open',
        head: { ref: 'publish-v1.2.0', repo: { full_name: 'o/r' } },
        base: { ref: 'v1.2.x' },
    },
    'GET /repos/o/r/git/ref/heads/publish-v1.2.0': {},
};

/**
 * @param {string} event
 * @param {Record<string, any>} routes
 */
async function state(event, routes) {
    const io = fakeIo({
        'token': 'job',
        'repository': 'o/r',
        'event': event,
        'number': event === 'issues' ? '3' : '7',
        'sender': 'm',
        'version': '1.2.0',
        'branch': 'publish-v1.2.0',
        'issue': '3',
        'package-name': '@perfective/build',
    });
    /** @type {Error | null} */
    let error = null;
    try {
        await publishPrState(io, { client: () => fakeGitHub(routes) });
    } catch (caught) {
        error = /** @type {Error} */ (caught);
    }
    return { io, error };
}

describe('publishPrState', () => {
    it('starts a new Publish branch from a label', async () => {
        const { io, error } = await state('issues', issueRoutes);

        assert.equal(error, null);
        assert.deepEqual(io.outputs, { pr: '', resume: 'false', backport: 'v1.2.x' });
    });

    it('resumes the open Publish PR of a label', async () => {
        const routes = {
            ...issueRoutes,
            'GET /repos/o/r/git/ref/heads/publish-v1.2.0': {},
            [openPrs]: [[pr(5, 'v1.2.x')]],
        };

        assert.deepEqual((await state('issues', routes)).io.outputs, { pr: '5', resume: 'true', backport: 'v1.2.x' });
        assert.deepEqual((await state('issues', { ...routes, [openPrs]: [[]] })).io.outputs, {
            pr: '',
            resume: 'true',
            backport: 'v1.2.x',
        });
    });

    it('continues the Publish PR of a comment', async () => {
        const { io } = await state('issue_comment', commentRoutes);

        assert.deepEqual(io.outputs, { pr: '7', resume: 'true', backport: 'v1.2.x' });
    });

    it('rejects a sender without write access', async () => {
        const { error } = await state('issues', {
            ...issueRoutes,
            'GET /repos/o/r/collaborators/m/permission': { permission: 'read' },
        });

        assert.equal(error?.message, 'm no longer has write access.');
    });

    it('rejects a release issue that changed', async () => {
        const issue = (/** @type {Record<string, any>} */ changes) => ({
            ...issueRoutes,
            'GET /repos/o/r/issues/3': {
                state: 'open',
                title: 'Release @perfective/build v1.2.0',
                labels: [{ name: 'claude' }],
                ...changes,
            },
        });
        assert.equal(
            (await state('issues', issue({ state: 'closed' }))).error?.message,
            'The release issue #3 is not open.',
        );
        assert.equal(
            (await state('issues', issue({ title: 'Release @perfective/build v1.3.0' }))).error?.message,
            'The release issue #3 no longer names v1.2.0.',
        );
        assert.equal(
            (await state('issues', issue({ labels: [{ name: 'Claude' }] }))).error?.message,
            'The release issue #3 no longer has the claude label.',
        );
    });

    it('requires that the last claude label change is its addition by the sender', async () => {
        const timeline = (/** @type {any[]} */ items) => ({
            ...issueRoutes,
            'PAGES /repos/o/r/issues/3/timeline?per_page=100': [items],
        });

        assert.equal(
            (
                await state(
                    'issues',
                    timeline([
                        { event: 'labeled', label: { name: 'claude' }, actor: { login: 'm' } },
                        { event: 'unlabeled', label: { name: 'claude' }, actor: { login: 'm' } },
                    ]),
                )
            ).error?.message,
            'The last claude label change on #3 is not its addition by m: unlabeled m.',
        );
        assert.equal(
            (await state('issues', timeline([{ event: 'labeled', label: { name: 'claude' }, actor: null }]))).error
                ?.message,
            'The last claude label change on #3 is not its addition by m: labeled undefined.',
        );
        assert.equal(
            (await state('issues', timeline([{ event: 'labeled', label: null }]))).error?.message,
            'The last claude label change on #3 is not its addition by m: no label event.',
        );
    });

    it('rejects a PR that is closed, from another branch, or into another base', async () => {
        const pull = (/** @type {Record<string, any>} */ changes) => ({
            ...commentRoutes,
            'GET /repos/o/r/pulls/7': {
                state: 'open',
                head: { ref: 'publish-v1.2.0', repo: { full_name: 'o/r' } },
                base: { ref: 'main' },
                ...changes,
            },
        });
        assert.equal((await state('issue_comment', pull({ state: 'closed' }))).error?.message, 'PR #7 is not open.');
        assert.equal(
            (await state('issue_comment', pull({ head: { ref: 'publish-v1.2.0', repo: null } }))).error?.message,
            'PR #7 is not from the publish-v1.2.0 branch in o/r.',
        );
        assert.equal(
            (await state('issue_comment', pull({ head: { ref: 'other', repo: { full_name: 'o/r' } } }))).error?.message,
            'PR #7 is not from the publish-v1.2.0 branch in o/r.',
        );
        assert.equal(
            (await state('issue_comment', pull({ base: { ref: 'v1.1.x' } }))).error?.message,
            'PR #7 goes into v1.1.x, not into main or v1.2.x.',
        );
    });

    it('stops at an existing tag or a merged Publish PR', async () => {
        assert.equal(
            (await state('issues', { ...issueRoutes, 'GET /repos/o/r/git/ref/tags/v1.2.0': {} })).error?.message,
            'The v1.2.0 tag already exists.',
        );
        assert.equal(
            (await state('issues', { ...issueRoutes, [closedPrs]: [[pr(4, 'main', '2026-12-01T00:00:00Z')]] })).error
                ?.message,
            'The Publish PR #4 from publish-v1.2.0 is already merged.',
        );
    });

    it('stops when the open Publish PRs are ambiguous or go into another base', async () => {
        const routes = { ...issueRoutes, 'GET /repos/o/r/git/ref/heads/publish-v1.2.0': {} };

        assert.equal(
            (await state('issues', { ...routes, [openPrs]: [[pr(5), pr(6, 'v1.2.x')]] })).error?.message,
            'More than one PR is open from publish-v1.2.0: #5, #6. Post the @claude request on the intended Publish PR.',
        );
        assert.equal(
            (await state('issues', { ...routes, [openPrs]: [[pr(5), pr(6, 'develop')]] })).error?.message,
            'PR #6 from publish-v1.2.0 goes into develop. A Publish PR goes into main or v1.2.x. Close it, or change its base.',
        );
    });

    it('requires the branch for a comment', async () => {
        const { error } = await state('issue_comment', {
            ...commentRoutes,
            'GET /repos/o/r/git/ref/heads/publish-v1.2.0': () => httpError(404),
        });

        assert.equal(error?.message, 'The publish-v1.2.0 branch does not exist.');
    });
});

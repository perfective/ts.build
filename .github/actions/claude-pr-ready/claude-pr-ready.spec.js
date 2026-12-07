import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo, pull } from '../lib/testing.js';
import { claudePrReady, readyMutation } from './claude-pr-ready.js';

/**
 * @param {Record<string, string>} inputs
 * @param {Record<string, any>} routes
 */
async function ready(inputs, routes) {
    const io = fakeIo({ token: 'job', repository: 'o/r', number: '4', ...inputs });
    /** @type {any[]} */
    const mutations = [];
    const github = fakeGitHub({
        ...routes,
        graphql: (/** @type {string} */ query, /** @type {any} */ variables) => {
            assert.equal(query, readyMutation);
            mutations.push(variables);
            return {};
        },
    });
    await claudePrReady(io, { client: () => github });
    return { io, mutations };
}

describe('claudePrReady', () => {
    const draft = { ...pull(4, 'feature/issue-2-x'), state: 'open', draft: true, node_id: 'PR_4' };

    it('marks the Claude issue PR of a PR event ready', async () => {
        const { io, mutations } = await ready({ 'is-pr': 'true' }, { 'GET /repos/o/r/pulls/4': draft });

        assert.deepEqual(mutations, [{ id: 'PR_4' }]);
        assert.deepEqual(io.lines, ['Marked PR #4 ready for review.']);
    });

    it('marks the open Claude PR of an issue ready', async () => {
        const { mutations } = await ready(
            { 'is-pr': 'false' },
            {
                'PAGES /repos/o/r/pulls?state=open&per_page=100': [
                    [{ ...draft, number: 9, head: { ...draft.head, ref: 'feature/issue-4-y' } }],
                ],
                'GET /repos/o/r/pulls/9': { ...draft, number: 9, node_id: 'PR_9' },
            },
        );

        assert.deepEqual(mutations, [{ id: 'PR_9' }]);
    });

    it('marks a Claude PR of a PR event ready on any feature/issue- branch', async () => {
        const { mutations } = await ready(
            { 'is-pr': 'true' },
            { 'GET /repos/o/r/pulls/4': { ...draft, head: { ...draft.head, ref: 'feature/issue-42' } } },
        );

        assert.deepEqual(mutations, [{ id: 'PR_4' }]);
    });

    it('leaves a PR that is ready', async () => {
        const { io, mutations } = await ready(
            { 'is-pr': 'true' },
            { 'GET /repos/o/r/pulls/4': { ...draft, draft: false } },
        );

        assert.deepEqual(mutations, []);
        assert.deepEqual(io.lines, []);
    });

    it('skips other PRs', async () => {
        for (const other of [
            { ...draft, state: 'closed' },
            { ...draft, user: { login: 'someone' } },
            { ...draft, user: null },
            { ...draft, head: { ...draft.head, repo: { full_name: 'fork/r' } } },
            { ...draft, head: { ...draft.head, ref: 'feature/other' } },
        ]) {
            const { io, mutations } = await ready({ 'is-pr': 'true' }, { 'GET /repos/o/r/pulls/4': other });

            assert.deepEqual(mutations, []);
            assert.deepEqual(io.lines, ['No PR that Claude opened for an issue.']);
        }
        const { io } = await ready({}, { 'PAGES /repos/o/r/pulls?state=open&per_page=100': [[]] });
        assert.deepEqual(io.lines, ['No PR that Claude opened for an issue.']);
    });
});

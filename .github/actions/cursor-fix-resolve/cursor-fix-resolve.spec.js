import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { cursorFixResolve } from './cursor-fix-resolve.js';

const sha = 'a'.repeat(40);
const before = 'b'.repeat(40);

/**
 * @param {string} id
 * @param {object} [options]
 * @param {number} [options.first]
 * @param {string} [options.cursor]
 * @param {{ __typename: string, login: string } | null} [options.author]
 * @param {string | null} [options.body]
 * @param {boolean} [options.resolved]
 */
function thread(
    id,
    {
        first = 11,
        cursor = 'cursor',
        author = { __typename: 'Bot', login: 'github-actions' },
        body = `Fixed in ${sha}.`,
        resolved = false,
    } = {},
) {
    return {
        id,
        isResolved: resolved,
        firstComment: { nodes: [{ databaseId: first, author: { login: cursor } }] },
        lastComment: { nodes: [{ author, body }] },
    };
}

/**
 * @param {Record<string, string>} inputs
 * @param {object[]} [threads]
 */
async function resolve(inputs, threads = []) {
    const github = fakeGitHub({
        graphql: (/** @type {string} */ query) =>
            query.startsWith('query')
                ? { repository: { pullRequest: { reviewThreads: { nodes: threads } } } }
                : { resolveReviewThread: { thread: {} } },
    });
    await cursorFixResolve(fakeIo({ token: 'job', repository: 'o/r', pr: '7', sha, before, ids: '11 12', ...inputs }), {
        client: () => github,
    });
    return github.calls.map(call => call.payload);
}

describe('cursorFixResolve', () => {
    it('resolves the saved threads whose last workflow reply names the commit', async () => {
        const calls = await resolve({}, [
            thread('fixed'),
            thread('already', { first: 12, body: `Already fixed in ${before}.` }),
            thread('resolved', { resolved: true }),
            thread('unsaved', { first: 13 }),
            thread('other', { cursor: 'other[bot]' }),
            thread('user', { author: { __typename: 'User', login: 'github-actions' } }),
            thread('nobody', { author: null }),
            thread('stranger', { author: { __typename: 'Bot', login: 'other' } }),
            thread('human', { body: `**NEEDS HUMAN** ${sha}` }),
            thread('unnamed', { body: 'Fixed.' }),
            thread('empty', { body: null }),
        ]);

        assert.deepEqual(calls, [{ owner: 'o', name: 'r', pr: 7 }, { thread: 'fixed' }, { thread: 'already' }]);
    });

    it('resolves nothing without saved findings', async () => {
        assert.deepEqual(await resolve({ ids: '' }, [thread('fixed')]), [{ owner: 'o', name: 'r', pr: 7 }]);
    });

    it('rejects an unexpected SHA', async () => {
        await assert.rejects(resolve({ sha: 'abc' }), { message: 'Unexpected commit SHA.' });
        await assert.rejects(resolve({ before: 'B'.repeat(40) }), { message: 'Unexpected commit SHA.' });
    });
});

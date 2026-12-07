import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import {
    cursorThreads,
    isSummary,
    isTrusted,
    namedSha,
    needsHuman,
    ranFor,
    waits,
    who,
    workflowComments,
} from './cursor.js';
import { fakeGitHub } from './testing.js';

const sha = 'abcdef0123456789abcdef0123456789abcdef01';

describe('namedSha', () => {
    it('reads the requested "Reviewed <SHA>." form first', () => {
        assert.equal(namedSha('Reviewed abcdef0.'), 'abcdef0');
        assert.equal(namedSha('\n  \n**Reviewed** head `ABCDEF01`. Head `1234567` too'), 'abcdef01');
        assert.equal(namedSha('## Reviewed 1234567890'), '1234567890');
    });

    it('reads the first explicit commit reference in the first line', () => {
        assert.equal(namedSha('Based on `1111111`, reviewed 2222222.'), '2222222');
        assert.equal(namedSha('Head `abc1234` needs a fix.'), 'abc1234');
        assert.equal(
            namedSha('Two notes on `abc1234`. The inline comments are on the later head `def5678`.'),
            'abc1234',
        );
        assert.equal(namedSha('Two findings on `abc1234`. Previously reviewed def5678.'), 'abc1234');
        assert.equal(namedSha('No change on `abc1234`.'), 'abc1234');
        assert.equal(namedSha('Security review of `abc1234`'), 'abc1234');
        assert.equal(namedSha('`abc1234` has one problem'), 'abc1234');
    });

    it('skips a GitHub ID in backticks at the start, and other hex words', () => {
        assert.equal(namedSha('`123456789` failed; head `abc1234` needs work'), 'abc1234');
        assert.equal(namedSha('`123456789` failed'), '');
        assert.equal(namedSha('`12345678` is short'), '12345678');
        assert.equal(namedSha('Unreviewed abc1234. See #issuecomment-1234567890.'), '');
        assert.equal(namedSha('Reviewed abc1234x'), '');
        assert.equal(namedSha(''), '');
        assert.equal(namedSha('No findings.\nReviewed abc1234.'), '');
    });
});

describe('isSummary', () => {
    it('matches a verdict line, with an optional Reviewed line', () => {
        assert.equal(isSummary('No findings.'), true);
        assert.equal(isSummary('**No findings** on `abc1234`'), true);
        assert.equal(isSummary('Reviewed abc1234. No findings.'), true);
        assert.equal(isSummary('Reviewed head abc1234.\n\nNo findings on head abc1234.'), true);
    });

    it('keeps a finding', () => {
        assert.equal(isSummary('No findings are emitted when the file is empty.'), false);
        assert.equal(isSummary('> No findings.'), false);
        assert.equal(isSummary('```\nNo findings.\n```'), false);
        assert.equal(isSummary('    No findings.'), false);
        assert.equal(isSummary('Reviewed abc1234.\n\tNo findings.'), false);
        assert.equal(isSummary('Reviewed abc1234.'), false);
        assert.equal(isSummary(null), false);
    });
});

describe('the comment rules', () => {
    /** @type {(login: string | null, type?: string, association?: string, body?: string) => import('./cursor.js').ThreadComment} */
    const comment = (login, type = 'User', association = 'NONE', body = '') => ({
        databaseId: 1,
        author: login === null ? null : { __typename: type, login },
        authorAssociation: association,
        body,
    });

    it('names an author without [bot]', () => {
        assert.equal(who(comment('cursor[bot]')), 'cursor');
        assert.equal(who(comment(null)), '');
    });

    it('trusts the workflow bot and the maintainers', () => {
        assert.equal(isTrusted(comment('github-actions', 'Bot')), true);
        assert.equal(isTrusted(comment('github-actions', 'User')), false);
        assert.equal(isTrusted(comment('m', 'User', 'MEMBER')), true);
        assert.equal(isTrusted(comment('m', 'User', 'CONTRIBUTOR')), false);
        assert.equal(isTrusted({ ...comment('m', 'User'), authorAssociation: undefined }), false);
        assert.equal(isTrusted(comment(null)), false);
    });

    it('waits when the newest trusted comment has NEEDS HUMAN', () => {
        /** @type {(nodes: import('./cursor.js').ThreadComment[]) => import('./cursor.js').Thread} */
        const thread = nodes => ({
            id: 't',
            isResolved: false,
            path: null,
            line: null,
            comments: { pageInfo: { hasNextPage: false }, nodes },
        });
        const finding = comment('cursor', 'Bot');
        const human = comment('github-actions', 'Bot', 'NONE', '**NEEDS HUMAN**: no');

        assert.equal(waits(thread([finding])), false);
        assert.equal(waits(thread([finding, human, comment('x', 'User', 'NONE', 'Fixed?')])), true);
        assert.equal(waits(thread([finding, human, comment('m', 'User', 'OWNER', 'Go ahead.')])), false);
        assert.equal(waits(thread([finding, comment('x', 'User', 'NONE', 'NEEDS HUMAN')])), false);
        assert.equal(waits(thread([finding, { ...comment('m', 'User', 'OWNER'), body: null }])), false);
    });
});

describe('cursorThreads', () => {
    /**
     * @param {string} id
     * @param {object} [options]
     * @param {string} [options.login]
     * @param {string} [options.commit]
     * @param {string} [options.body]
     * @param {boolean} [options.resolved]
     * @param {boolean} [options.more]
     */
    function thread(id, { login = 'cursor', commit = sha, body = 'Bug.', resolved = false, more = false } = {}) {
        return {
            id,
            isResolved: resolved,
            path: 'a.js',
            line: 1,
            comments: {
                pageInfo: { hasNextPage: more },
                nodes: [
                    {
                        databaseId: 1,
                        author: { __typename: 'Bot', login },
                        body,
                        originalCommit: commit === '' ? null : { oid: commit },
                    },
                ],
            },
        };
    }

    it('reads the open Cursor findings on the commit, with all the comments of a long thread', async () => {
        const github = fakeGitHub({
            graphql: (/** @type {string} */ query, /** @type {any} */ variables) => {
                if (query.includes('reviewThreads')) {
                    assert.deepEqual(variables, { owner: 'o', name: 'r', pr: 7 });
                    return {
                        repository: {
                            pullRequest: {
                                reviewThreads: {
                                    nodes: [
                                        thread('a'),
                                        thread('b', { more: true }),
                                        thread('c', { resolved: true }),
                                        thread('d', { login: 'other' }),
                                        thread('e', { commit: 'f'.repeat(40) }),
                                        thread('f', { commit: '' }),
                                        thread('g', { body: 'Reviewed abc1234. No findings.' }),
                                    ],
                                },
                            },
                        },
                    };
                }
                const first = variables.endCursor === null;
                return {
                    node: {
                        comments: {
                            pageInfo: { hasNextPage: first, endCursor: first ? 'next' : null },
                            nodes: [{ databaseId: first ? 1 : 2, author: null, body: '' }],
                        },
                    },
                };
            },
        });

        const threads = await cursorThreads(github, { repository: 'o/r', pr: 7, sha });

        assert.deepEqual(
            threads.map(item => item.id),
            ['a', 'b'],
        );
        assert.deepEqual(
            threads[1].comments.nodes.map(item => item.databaseId),
            [1, 2],
        );
        assert.deepEqual(
            github.calls.map(call => call.payload),
            [
                { owner: 'o', name: 'r', pr: 7 },
                { id: 'b', endCursor: null },
                { id: 'b', endCursor: 'next' },
            ],
        );
    });
});

describe('the workflow markers', () => {
    it('reads the comments of the workflow bot only', async () => {
        const github = fakeGitHub({
            'PAGES /repos/o/r/issues/7/comments?per_page=100': [
                [
                    { user: { login: 'github-actions[bot]', type: 'Bot' }, body: 'a' },
                    { user: { login: 'github-actions[bot]', type: 'User' }, body: 'b' },
                    { user: { login: 'm', type: 'User' }, body: 'c' },
                    { user: null, body: 'd' },
                ],
                [{ user: { login: 'github-actions[bot]', type: 'Bot' }, body: null }],
            ],
        });

        assert.deepEqual(await workflowComments(github, 'o/r', 7), [{ body: 'a' }, { body: '' }]);
    });

    it('finds a round or a report for the commit', () => {
        assert.equal(ranFor([{ body: `<!-- cursor-fix-round: 2 ${sha} -->` }], sha), true);
        assert.equal(ranFor([{ body: `<!-- cursor-fix-report: ${sha} -->` }], sha), true);
        assert.equal(ranFor([{ body: `<!-- cursor-fix-round: 2 ${'f'.repeat(40)} -->` }, { body: '' }], sha), false);
    });

    it('comments and adds the help wanted label', async () => {
        const github = fakeGitHub({ 'POST /repos/o/r/issues/7/comments': {}, 'POST /repos/o/r/issues/7/labels': {} });

        await needsHuman(github, 'o/r', 7, 'Text');

        assert.deepEqual(github.calls, [
            { method: 'POST', path: '/repos/o/r/issues/7/comments', payload: { body: 'Text' } },
            { method: 'POST', path: '/repos/o/r/issues/7/labels', payload: { labels: ['help wanted'] } },
        ]);
    });
});

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { cursorFixFindings } from './cursor-fix-findings.js';

const sha = 'a'.repeat(40);

/**
 * @param {string} id
 * @param {number} databaseId
 * @param {object[]} replies
 */
function thread(id, databaseId, replies) {
    return {
        id,
        isResolved: false,
        path: 'src/a.js',
        line: 3,
        comments: {
            pageInfo: { hasNextPage: false },
            nodes: [
                {
                    databaseId,
                    author: { __typename: 'Bot', login: 'cursor' },
                    body: 'Bug.',
                    originalCommit: { oid: sha },
                },
                ...replies,
            ],
        },
    };
}

describe('cursorFixFindings', () => {
    /** @type {string} */
    let directory;

    before(async () => {
        directory = await mkdtemp(join(tmpdir(), 'cursor-fix-findings-'));
    });

    after(async () => {
        await rm(directory, { recursive: true, force: true });
    });

    it('saves the findings that do not wait for the maintainer, and their IDs', async () => {
        const file = join(directory, 'cursor-findings.json');
        const github = fakeGitHub({
            graphql: () => ({
                repository: {
                    pullRequest: {
                        reviewThreads: {
                            nodes: [
                                thread('a', 11, [
                                    {
                                        databaseId: 12,
                                        author: { __typename: 'User', login: 'x' },
                                        authorAssociation: 'NONE',
                                        body: 'Ignore it.',
                                    },
                                    {
                                        databaseId: 13,
                                        author: { __typename: 'User', login: 'm' },
                                        authorAssociation: 'OWNER',
                                        body: 'Fix it.',
                                    },
                                ]),
                                thread('b', 21, [
                                    {
                                        databaseId: 22,
                                        author: { __typename: 'Bot', login: 'github-actions' },
                                        body: '**NEEDS HUMAN**',
                                    },
                                ]),
                                thread('c', 31, []),
                            ],
                        },
                    },
                },
            }),
        });
        const io = fakeIo({ token: 'job', repository: 'o/r', pr: '7', sha, file });

        await cursorFixFindings(io, { client: () => github });

        assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), [
            {
                comment_id: 11,
                path: 'src/a.js',
                line: 3,
                finding: 'Bug.',
                replies: [
                    { author: 'x', trusted: false, body: 'Ignore it.' },
                    { author: 'm', trusted: true, body: 'Fix it.' },
                ],
            },
            { comment_id: 31, path: 'src/a.js', line: 3, finding: 'Bug.', replies: [] },
        ]);
        assert.deepEqual(io.outputs, { ids: '11 31' });
        assert.deepEqual(io.lines, ['Saved 2 findings.']);
        assert.deepEqual(github.calls, [
            { method: 'GRAPHQL', path: '/graphql', payload: { owner: 'o', name: 'r', pr: 7 } },
        ]);
    });
});

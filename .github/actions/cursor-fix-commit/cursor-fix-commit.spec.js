import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { cursorFixCommit, recordedCommits } from './cursor-fix-commit.js';

const reviewed = 'b'.repeat(40);
const made = 'c'.repeat(40);
const second = 'd'.repeat(40);

/**
 * @param {string} id
 * @param {string} [name]
 */
function use(id, name = 'mcp__github_file_ops__commit_files') {
    return { type: 'assistant', message: { content: [{ type: 'tool_use', id, name }] } };
}

/**
 * @param {string} id
 * @param {unknown} content
 * @param {boolean} [isError]
 */
function result(id, content, isError = false) {
    return {
        type: 'user',
        message: { content: [{ type: 'tool_result', tool_use_id: id, is_error: isError, content }] },
    };
}

/** @param {string} sha */
const commitResult = sha => JSON.stringify({ commit: { sha } });

describe('recordedCommits', () => {
    it('reads the SHAs from the successful results of the commit tools', () => {
        assert.deepEqual(
            recordedCommits([
                use('1'),
                result('1', commitResult(second)),
                use('2', 'mcp__github_file_ops__delete_files'),
                result('2', [{ type: 'text', text: commitResult(made) }, { type: 'image' }]),
                result('2', commitResult(made)),
            ]),
            [made, second],
        );
    });

    it('ignores the other results and the text of Claude', () => {
        assert.deepEqual(
            recordedCommits([
                null,
                { type: 'assistant', message: { content: `Committed ${made}.` } },
                { type: 'assistant', message: { content: [null, { type: 'text', text: commitResult(made) }] } },
                use('1'),
                use('2', 'Bash'),
                result('1', commitResult(made), true),
                result('2', commitResult(made)),
                result('3', commitResult(made)),
                result('1', 'not JSON'),
                result('1', commitResult('abc')),
                result('1', 'null'),
                { type: 'user' },
            ]),
            [],
        );
    });

    it('reads a result as the jq filter of the shell did', () => {
        /** @param {Record<string, unknown>} fields */
        const success = fields => ({
            type: 'user',
            message: { content: [{ type: 'tool_result', tool_use_id: '1', content: commitResult(made), ...fields }] },
        });
        // A null part is skipped, and the values of an object are its parts.
        assert.deepEqual(recordedCommits([use('1'), result('1', [null, { type: 'text', text: commitResult(made) }])]), [
            made,
        ]);
        assert.deepEqual(recordedCommits([use('1'), result('1', { a: { type: 'text', text: commitResult(made) } })]), [
            made,
        ]);
        // `.is_error | not`: only missing, null, and false are a success.
        assert.deepEqual(recordedCommits([use('1'), success({ is_error: null })]), [made]);
        assert.deepEqual(recordedCommits([use('1'), success({ is_error: 0 }), success({ is_error: '' })]), []);
    });

    it('throws when a result of a commit tool cannot be read, as jq failed', () => {
        for (const content of [null, undefined, 5, [5], [[]]]) {
            assert.throws(() => recordedCommits([use('1'), result('1', content)]), TypeError);
        }
        // A result of another tool is not read.
        assert.deepEqual(recordedCommits([use('1'), result('2', null)]), []);
    });
});

describe('cursorFixCommit', () => {
    /** @type {string} */
    let directory;
    let files = 0;

    before(async () => {
        directory = await mkdtemp(join(tmpdir(), 'cursor-fix-commit-'));
    });

    after(async () => {
        await rm(directory, { recursive: true, force: true });
    });

    /**
     * @param {object} options
     * @param {unknown} [options.execution] The execution file content; `undefined` for no file.
     * @param {string} [options.tip]
     * @param {object} [options.commit]
     */
    async function check({ execution, tip = reviewed, commit = {} }) {
        let file = '';
        if (execution !== undefined) {
            files += 1;
            file = join(directory, `execution-${files}.json`);
            await writeFile(file, typeof execution === 'string' ? execution : JSON.stringify(execution));
        }
        const github = fakeGitHub({
            'GET /repos/o/r/git/ref/heads/feature/issue-1-x': { object: { sha: tip } },
            [`GET /repos/o/r/commits/${made}`]: {
                parents: [{ sha: reviewed }],
                commit: { verification: { verified: true } },
                author: { login: 'claude[bot]', type: 'Bot' },
                ...commit,
            },
            'POST /repos/o/r/issues/7/comments': {},
            'POST /repos/o/r/issues/7/labels': {},
        });
        const io = fakeIo({
            'token': 'job',
            'repository': 'o/r',
            'branch': 'feature/issue-1-x',
            'before': reviewed,
            'execution-file': file,
            'pr': '7',
            'run-url': 'RUN',
        });
        /** @type {Error | null} */
        let error = null;
        try {
            await cursorFixCommit(io, { client: () => github });
        } catch (caught) {
            error = /** @type {Error} */ (caught);
        }
        return { io, error, posts: github.calls.filter(call => call.method === 'POST') };
    }

    const one = [use('1'), result('1', commitResult(made))];

    it('verifies the one commit of the run', async () => {
        const { io, error, posts } = await check({ execution: one, tip: made });

        assert.equal(error, null);
        assert.deepEqual(io.outputs, { state: 'verified', sha: made, tip: made, reason: '' });
        assert.deepEqual(io.lines, ['Commit state: verified. ']);
        assert.deepEqual(posts, []);
    });

    it('reads an execution file with a byte order mark, as jq did', async () => {
        const { io, error } = await check({ execution: `﻿${JSON.stringify(one)}`, tip: made });

        assert.equal(error, null);
        assert.deepEqual(io.outputs, { state: 'verified', sha: made, tip: made, reason: '' });
    });

    it('finds no commit when the tip is the reviewed commit', async () => {
        const { io, error } = await check({ execution: [] });

        assert.equal(error, null);
        assert.deepEqual(io.outputs, { state: 'none', sha: reviewed, tip: reviewed, reason: '' });
    });

    it('reports a tip that it cannot tie to the run', async () => {
        const { io, error, posts } = await check({ execution: [], tip: made });
        const reason = `This run made no commit, but the branch tip is \`${made}\`.`;

        assert.equal(error?.message, reason);
        assert.deepEqual(io.outputs, { state: 'unverified', sha: reviewed, tip: made, reason });
        assert.deepEqual(posts, [
            {
                method: 'POST',
                path: '/repos/o/r/issues/7/comments',
                payload: {
                    body:
                        `**NEEDS HUMAN**: the Cursor fix run (RUN) cannot tie the branch tip to its commit.\n${reason}\n\n`
                        + 'The workflow resolved no threads. Examine the branch tip and the open Cursor threads.\n\n'
                        + '*Posted by GitHub Actions (Cursor Fix workflow)*',
                },
            },
            { method: 'POST', path: '/repos/o/r/issues/7/labels', payload: { labels: ['help wanted'] } },
        ]);
    });

    it('warns when it cannot read the execution file', async () => {
        const unreadable = `The workflow cannot read the commits of this run, and the branch tip is \`${made}\`.`;
        for (const execution of [undefined, 'not JSON', { messages: [] }]) {
            const { io, error } = await check({ execution, tip: made });

            assert.equal(error?.message, unreadable);
            assert.equal(io.lines[0], '::warning::The workflow cannot read the execution file of the Claude step.');
        }
        assert.equal((await check({})).io.outputs.state, 'none');
    });

    it('treats an unreadable commit result as an unreadable execution file', async () => {
        const execution = [use('1'), result('1', null)];
        const warning = '::warning::The workflow cannot read the execution file of the Claude step.';

        const unchanged = await check({ execution });
        assert.equal(unchanged.error, null);
        assert.equal(unchanged.io.lines[0], warning);
        assert.deepEqual(unchanged.io.outputs, { state: 'none', sha: reviewed, tip: reviewed, reason: '' });

        const moved = await check({ execution, tip: made });
        const reason = `The workflow cannot read the commits of this run, and the branch tip is \`${made}\`.`;
        assert.equal(moved.error?.message, reason);
        assert.deepEqual(moved.io.outputs, { state: 'unverified', sha: reviewed, tip: made, reason });
        assert.equal(moved.posts.length, 2);
    });

    it('rejects more than one commit, or a tip that is not the commit', async () => {
        assert.equal(
            (await check({ execution: [...one, use('2'), result('2', commitResult(second))], tip: made })).error
                ?.message,
            `This run made 2 commits, not one: ${made} ${second}.`,
        );
        assert.equal(
            (await check({ execution: one, tip: second })).error?.message,
            `The branch tip \`${second}\` is not the commit \`${made}\` of this run.`,
        );
    });

    it('rejects a commit that is not a verified direct child by the Claude GitHub App', async () => {
        const child = `The commit \`${made}\` of this run is not a direct child of the reviewed commit.`;
        assert.equal(
            (await check({ execution: one, tip: made, commit: { parents: [{ sha: second }] } })).error?.message,
            child,
        );
        assert.equal(
            (await check({ execution: one, tip: made, commit: { parents: [{ sha: reviewed }, { sha: second }] } }))
                .error?.message,
            child,
        );
        assert.equal(
            (await check({ execution: one, tip: made, commit: { commit: { verification: null } } })).error?.message,
            `GitHub does not verify the signature of the commit \`${made}\` of this run.`,
        );
        const author = `The Claude GitHub App is not the author of the commit \`${made}\` of this run.`;
        assert.equal((await check({ execution: one, tip: made, commit: { author: null } })).error?.message, author);
        assert.equal(
            (await check({ execution: one, tip: made, commit: { author: { login: 'claude[bot]', type: 'User' } } }))
                .error?.message,
            author,
        );
    });
});

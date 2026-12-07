import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo, pull } from '../lib/testing.js';
import { claudeLock } from './claude-lock.js';

/**
 * @param {Record<string, string>} inputs
 * @param {any} [answer] The PR.
 */
async function lock(inputs, answer) {
    const io = fakeIo({ token: 'job', repository: 'o/r', number: '7', ...inputs });
    const github = fakeGitHub({ 'GET /repos/o/r/pulls/7': answer });
    await claudeLock(io, { client: () => github });
    return io;
}

describe('claudeLock', () => {
    it('locks an issue by its number', async () => {
        const io = await lock({ 'is-pr': 'false' });

        assert.deepEqual(io.outputs, { 'lock': '7', 'claude-pr': '', 'fork': 'false', 'publish': 'false' });
    });

    it('locks a Claude issue PR by its issue', async () => {
        const io = await lock({ 'is-pr': 'true' }, pull(7, 'feature/issue-3-20261201'));

        assert.deepEqual(io.outputs, { 'lock': '3', 'claude-pr': '7', 'fork': 'false', 'publish': 'false' });
    });

    it('locks by the digits of the branch, as Cursor Fix does', async () => {
        const io = await lock({ 'is-pr': 'true' }, pull(8, 'feature/issue-007-fix'));

        assert.equal(io.outputs.lock, '007');
    });

    it('locks another PR by its number', async () => {
        const io = await lock({ 'is-pr': 'true' }, pull(7, 'renovate/x', { login: 'renovate[bot]' }));

        assert.deepEqual(io.outputs, { 'lock': '7', 'claude-pr': '', 'fork': 'false', 'publish': 'false' });
    });

    it('finds a fork PR, also from a deleted fork', async () => {
        for (const repo of ['fork/r', null]) {
            const io = await lock({ 'is-pr': 'true' }, pull(7, 'publish-v1.0.0', { repo }));

            assert.deepEqual(io.outputs, { 'lock': '7', 'claude-pr': '', 'fork': 'true', 'publish': 'false' });
            assert.deepEqual(io.lines, ['::notice::PR #7 is from a fork, so Claude does not run on it.']);
        }
    });

    it('finds a Publish PR', async () => {
        const io = await lock({ 'is-pr': 'true' }, pull(7, 'publish-v1.0.0', { login: 'someone' }));

        assert.equal(io.outputs.publish, 'true');
        assert.deepEqual(io.lines, ['::notice::PR #7 is a Publish PR, so the Publish PR workflow handles it.']);
    });
});

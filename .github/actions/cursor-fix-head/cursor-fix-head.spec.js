import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { cursorFixHead } from './cursor-fix-head.js';

const sha = 'a'.repeat(40);
const comments = 'PAGES /repos/o/r/issues/7/comments?per_page=100';

/**
 * @param {{ code: number, stdout: string, stderr: string }} head
 * @param {object[]} [markers]
 */
async function check(head, markers = []) {
    const io = fakeIo({ token: 'job', repository: 'o/r', pr: '7', sha });
    /** @type {unknown[][]} */
    const calls = [];
    /** @type {Error | null} */
    let error = null;
    try {
        await cursorFixHead(io, {
            client: () => fakeGitHub({ [comments]: [markers] }),
            exec: async (...args) => {
                calls.push(args);
                return head;
            },
            cwd: '/w',
        });
    } catch (caught) {
        error = /** @type {Error} */ (caught);
    }
    return { io, calls, error };
}

describe('cursorFixHead', () => {
    it('confirms the reviewed commit at the tip', async () => {
        const { io, calls } = await check({ code: 0, stdout: `${sha}\n`, stderr: '' });

        assert.deepEqual(calls, [['git', ['rev-parse', 'HEAD'], { cwd: '/w' }]]);
        assert.deepEqual(io.outputs, { current: 'true' });
    });

    it('stops when the branch moved', async () => {
        const { io } = await check({ code: 0, stdout: 'b'.repeat(40), stderr: '' });

        assert.deepEqual(io.lines, ['The branch moved past the reviewed commit. A new review follows.']);
        assert.deepEqual(io.outputs, { current: 'false' });
    });

    it('stops when a round for the commit already ran', async () => {
        const { io } = await check({ code: 0, stdout: sha, stderr: '' }, [
            { user: { login: 'github-actions[bot]', type: 'Bot' }, body: `<!-- cursor-fix-round: 1 ${sha} -->` },
        ]);

        assert.deepEqual(io.lines, [`A fix round or a report for ${sha} already ran.`]);
        assert.deepEqual(io.outputs, { current: 'false' });
    });

    it('fails when git fails', async () => {
        const { error } = await check({ code: 128, stdout: '', stderr: 'fatal: not a git repository\n' });

        assert.equal(error?.message, 'git rev-parse exited 128: fatal: not a git repository');
    });
});

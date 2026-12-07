import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { cursorFixReport } from './cursor-fix-report.js';

const sha = 'a'.repeat(40);

/**
 * @param {string} head
 * @param {object[]} [comments]
 */
async function report(head, comments = []) {
    const github = fakeGitHub({
        'GET /repos/o/r/pulls/7': { head: { sha: head } },
        'PAGES /repos/o/r/issues/7/comments?per_page=100': [comments],
        'POST /repos/o/r/issues/7/comments': {},
        'POST /repos/o/r/issues/7/labels': {},
    });
    const io = fakeIo({ token: 'job', repository: 'o/r', pr: '7', sha });
    await cursorFixReport(io, { client: () => github });
    return { io, posts: github.calls.filter(call => call.method === 'POST') };
}

describe('cursorFixReport', () => {
    it('reports the remaining findings and adds the help wanted label', async () => {
        const { posts } = await report(sha);

        assert.deepEqual(posts, [
            {
                method: 'POST',
                path: '/repos/o/r/issues/7/comments',
                payload: {
                    body:
                        `Cursor findings remain on \`${sha}\` after two fix rounds.\n**NEEDS HUMAN**: examine the open Cursor threads.\n\n`
                        + `*Posted by GitHub Actions (Cursor Fix workflow)*\n\n<!-- cursor-fix-report: ${sha} -->`,
                },
            },
            { method: 'POST', path: '/repos/o/r/issues/7/labels', payload: { labels: ['help wanted'] } },
        ]);
    });

    it('does nothing after a push or a report', async () => {
        const moved = await report('b'.repeat(40));
        const reported = await report(sha, [
            { user: { login: 'github-actions[bot]', type: 'Bot' }, body: `<!-- cursor-fix-report: ${sha} -->` },
        ]);

        assert.deepEqual(moved.posts, []);
        assert.deepEqual(moved.io.lines, [
            `The branch moved past the reviewed commit to ${'b'.repeat(40)}. A new review follows.`,
        ]);
        assert.deepEqual(reported.posts, []);
        assert.deepEqual(reported.io.lines, [`A report for ${sha} already ran.`]);
    });
});

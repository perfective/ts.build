import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { cursorFixRound, roundComment } from './cursor-fix-round.js';

const round = { round: '1', before: 'b', after: 'a', tip: 't' };
const end = '\n\n*Posted by GitHub Actions (Cursor Fix workflow)*\n\n<!-- cursor-fix-round: 1 b -->';

describe('roundComment', () => {
    it('reports the result of the round', () => {
        assert.equal(
            roundComment({ ...round, state: 'none' }),
            `Cursor fix round 1 of 2 for \`b\`.\nClaude did not push a commit. The open findings wait for the maintainer.${end}`,
        );
        assert.equal(
            roundComment({ ...round, state: '' }),
            `Cursor fix round 1 of 2 for \`b\`.\nThe branch tip \`t\` is not a verified commit of this run. No threads were resolved.${end}`,
        );
    });
});

describe('cursorFixRound', () => {
    it('posts the marker', async () => {
        const github = fakeGitHub({ 'POST /repos/o/r/issues/7/comments': {} });

        await cursorFixRound(fakeIo({ token: 'job', repository: 'o/r', pr: '7', state: 'verified', ...round }), {
            client: () => github,
        });

        assert.deepEqual(github.calls, [
            {
                method: 'POST',
                path: '/repos/o/r/issues/7/comments',
                payload: {
                    body: `Cursor fix round 1 of 2 for \`b\`.\nClaude pushed \`a\`. Cursor reviews it next.${end}`,
                },
            },
        ]);
    });
});

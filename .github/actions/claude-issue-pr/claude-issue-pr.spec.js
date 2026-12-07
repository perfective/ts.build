import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo, pull } from '../lib/testing.js';
import { claudeIssuePr, note } from './claude-issue-pr.js';

describe('claudeIssuePr', () => {
    it('takes away the commit tools when the issue has an open Claude PR', async () => {
        const io = fakeIo({ token: 'job', repository: 'o/r', number: '4' });
        const github = fakeGitHub({
            'PAGES /repos/o/r/pulls?state=open&per_page=100': [[pull(8, 'feature/issue-4-x')]],
        });

        await claudeIssuePr(io, { client: () => github });

        assert.deepEqual(io.outputs, {
            'claude-args':
                "--disallowedTools mcp__github_file_ops__commit_files mcp__github_file_ops__delete_files --append-system-prompt '"
                + note('4', 8)
                + "'",
        });
        assert.ok(!note('4', 8).includes("'"));
        assert.ok(note('4', 8).startsWith('Issue #4 already has an open PR, #8,'));
    });

    it('sets nothing without an open Claude PR', async () => {
        const io = fakeIo({ token: 'job', repository: 'o/r', number: '4' });
        const github = fakeGitHub({ 'PAGES /repos/o/r/pulls?state=open&per_page=100': [[]] });

        await claudeIssuePr(io, { client: () => github });

        assert.deepEqual(io.outputs, {});
    });
});

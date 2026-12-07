import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { claudeIssue, openIssuePr, publishBranch } from './claude.js';
import { fakeGitHub, pull } from './testing.js';

describe('publishBranch', () => {
    it('matches the Publish branches', () => {
        assert.equal(publishBranch.test('publish-v1.2.3'), true);
        assert.equal(publishBranch.test('publish-v1.2.3-rc.1'), true);
        assert.equal(publishBranch.test('publish-v1.2'), false);
        assert.equal(publishBranch.test('feature/publish-v1.2.3'), false);
    });
});

describe('claudeIssue', () => {
    it('reads the issue of a Claude issue branch in the repository', () => {
        assert.equal(claudeIssue(pull(5, 'feature/issue-12-20261201'), 'o/r'), '12');
    });

    it('keeps the digits of the branch as they are', () => {
        assert.equal(claudeIssue(pull(5, 'feature/issue-007-fix'), 'o/r'), '007');
    });

    it('ignores other authors, forks, and branches', () => {
        assert.equal(claudeIssue(pull(5, 'feature/issue-12-x', { login: 'someone' }), 'o/r'), null);
        assert.equal(claudeIssue(pull(5, 'feature/issue-12-x', { repo: 'fork/r' }), 'o/r'), null);
        assert.equal(claudeIssue(pull(5, 'feature/issue-12-x', { repo: null }), 'o/r'), null);
        assert.equal(claudeIssue(pull(5, 'feature/issue-12'), 'o/r'), null);
        assert.equal(claudeIssue({ ...pull(5, 'feature/issue-12-x'), user: null }, 'o/r'), null);
    });
});

describe('openIssuePr', () => {
    it('finds the newest open Claude PR of the issue', async () => {
        const github = fakeGitHub({
            'PAGES /repos/o/r/pulls?state=open&per_page=100': [
                [pull(3, 'feature/issue-12-a'), pull(9, 'feature/issue-12-b')],
                [pull(10, 'feature/issue-120-c'), pull(11, 'feature/issue-12-d', { login: 'someone' })],
            ],
        });

        assert.equal(await openIssuePr(github, 'o/r', 12), 9);
        assert.equal(await openIssuePr(github, 'o/r', '7'), null);
    });

    it('matches the literal branch prefix of the issue', async () => {
        const github = fakeGitHub({
            'PAGES /repos/o/r/pulls?state=open&per_page=100': [[pull(4, 'feature/issue-007-fix')]],
        });

        assert.equal(await openIssuePr(github, 'o/r', 7), null);
        assert.equal(await openIssuePr(github, 'o/r', '007'), 4);
    });
});

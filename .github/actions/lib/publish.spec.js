import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { backportBranch, hasWriteAccess, publishPrs, refExists, versionPattern } from './publish.js';
import { fakeGitHub, httpError } from './testing.js';

describe('versionPattern', () => {
    it('matches a version with an optional prerelease', () => {
        assert.equal(versionPattern.test('1.2.3'), true);
        assert.equal(versionPattern.test('1.2.3-rc.1'), true);
        assert.equal(versionPattern.test('v1.2.3'), false);
        assert.equal(versionPattern.test('1.2'), false);
    });
});

describe('hasWriteAccess', () => {
    const path = 'GET /repos/o/r/collaborators/u/permission';

    it('accepts admin, maintain, and write', async () => {
        for (const permission of ['admin', 'maintain', 'write']) {
            assert.equal(await hasWriteAccess(fakeGitHub({ [path]: { permission } }), 'o/r', 'u'), true);
        }
        assert.equal(await hasWriteAccess(fakeGitHub({ [path]: { permission: 'triage' } }), 'o/r', 'u'), false);
    });

    it('treats a 404 as no access and fails on another error', async () => {
        assert.equal(await hasWriteAccess(fakeGitHub({ [path]: () => httpError(404) }), 'o/r', 'u'), false);
        await assert.rejects(hasWriteAccess(fakeGitHub({ [path]: () => httpError(502, 'Bad') }), 'o/r', 'u'), {
            message: 'Could not read the permission of u: GET /fake failed with HTTP 502: Bad',
        });
    });
});

describe('refExists', () => {
    it('reads a ref, and treats only a 404 as missing', async () => {
        const github = fakeGitHub({
            'GET /repos/o/r/git/ref/tags/v1.0.0': {},
            'GET /repos/o/r/git/ref/tags/v2.0.0': () => httpError(404),
            'GET /repos/o/r/git/ref/heads/x': () => httpError(500, 'Error'),
        });

        assert.equal(await refExists(github, 'o/r', 'tags/v1.0.0'), true);
        assert.equal(await refExists(github, 'o/r', 'tags/v2.0.0'), false);
        await assert.rejects(refExists(github, 'o/r', 'heads/x'), {
            message: 'Could not read the heads/x ref: GET /fake failed with HTTP 500: Error',
        });
    });
});

describe('backportBranch', () => {
    it('names the branch of the minor version', () => {
        assert.equal(backportBranch('1.2.3-rc.1'), 'v1.2.x');
    });
});

describe('publishPrs', () => {
    /**
     * @param {number} number
     * @param {object} [options]
     * @param {string | null} [options.repo]
     * @param {string} [options.ref]
     * @param {string | null} [options.merged]
     */
    function pr(number, { repo = 'o/r', ref = 'publish-v1.0.0', merged = null } = {}) {
        return {
            number,
            html_url: `https://github.com/o/r/pull/${number}`,
            head: { ref, repo: repo === null ? null : { full_name: repo } },
            base: { ref: 'main' },
            merged_at: merged,
        };
    }

    it('lists the open PRs from the branch in the repository', async () => {
        const github = fakeGitHub({
            'PAGES /repos/o/r/pulls?state=open&head=o%3Apublish-v1.0.0&per_page=100': [
                [pr(9), pr(3), pr(4, { repo: 'fork/r' }), pr(5, { repo: null }), pr(6, { ref: 'other' })],
            ],
        });

        assert.deepEqual(await publishPrs(github, 'o/r', 'publish-v1.0.0', 'open'), [
            { number: 3, base: 'main', url: 'https://github.com/o/r/pull/3' },
            { number: 9, base: 'main', url: 'https://github.com/o/r/pull/9' },
        ]);
    });

    it('lists the merged PRs from the branch', async () => {
        const github = fakeGitHub({
            'PAGES /repos/o/r/pulls?state=closed&head=o%3Apublish-v1.0.0&per_page=100': [
                [pr(3), pr(4, { merged: '2026-12-01T00:00:00Z' })],
            ],
        });

        assert.deepEqual(
            (await publishPrs(github, 'o/r', 'publish-v1.0.0', 'merged')).map(item => item.number),
            [4],
        );
    });
});

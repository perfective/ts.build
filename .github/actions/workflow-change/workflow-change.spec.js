import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo, httpError } from '../lib/testing.js';
import { fileLine, label, watched, watchedEntries, watchedPath, workflowChange } from './workflow-change.js';

const inputs = { 'token': 'job', 'repository': 'o/r', 'number': '5', 'base-sha': 'base', 'head-sha': 'head' };
const compare = 'GET /repos/o/r/compare/base...head?per_page=100';

/**
 * @param {number} count
 * @param {string} [prefix]
 */
function plainFiles(count, prefix = 'src/file') {
    return Array.from({ length: count }, (_, index) => ({ status: 'modified', filename: `${prefix}${index}.js` }));
}

/**
 * @param {number} count
 * @param {number} [start]
 */
function shas(count, start = 0) {
    return Array.from({ length: count }, (_, index) => ({ sha: `c${start + index}` }));
}

/**
 * A commit page.
 * @param {string} sha
 * @param {any[]} files
 */
function commitPage(sha, files) {
    return {
        sha,
        files,
        author: { login: 'dev' },
        committer: null,
        commit: { author: { name: 'Dev' }, committer: { name: 'GitHub' } },
    };
}

/**
 * @param {Record<string, any>} routes
 */
function setUp(routes) {
    const github = fakeGitHub({
        'POST /repos/o/r/labels': {},
        'POST /repos/o/r/issues/5/labels': {},
        ...routes,
    });
    return { github, client: () => github };
}

describe('watched paths', () => {
    it('watch the workflows, the actions, and the agent configuration', () => {
        for (const path of [
            '.github/workflows/ci.yaml',
            '.github/actions/lib/core.js',
            '.claude/settings.json',
            '.agents/skills/a.md',
            '.cursor/rules/x.mdc',
            'AGENTS.md',
            'CLAUDE.md',
            '.mcp.json',
            'renovate.json',
            '.github/CODEOWNERS',
        ]) {
            assert.equal(watchedPath(path), true, path);
        }
        for (const path of ['src/index.js', 'docs/AGENTS.md', '.github/dependabot.yml', '']) {
            assert.equal(watchedPath(path), false, path);
        }
    });

    it('watch the old path of a rename', () => {
        assert.equal(watched({ filename: 'old.yaml', previous_filename: '.github/workflows/old.yaml' }), true);
        assert.equal(watched({ filename: 'a.js' }), false);
        assert.equal(watched({}), false);
    });

    it('describe a file', () => {
        assert.equal(fileLine({ status: 'renamed', filename: 'b', previous_filename: 'a' }), 'renamed b (from a)');
        assert.equal(fileLine({ status: 'added', filename: 'b' }), 'added b');
    });

    it('list the watched blobs and submodules of a tree in order', () => {
        const tree = {
            tree: [
                { path: 'AGENTS.md', mode: '100644', type: 'blob', sha: '2' },
                { path: '.claude', mode: '040000', type: 'tree', sha: '3' },
                { path: '.claude/skills', mode: '120000', type: 'blob', sha: '1' },
                { path: '.cursor/module', mode: '160000', type: 'commit', sha: '4' },
                { path: 'src/index.js', mode: '100644', type: 'blob', sha: '5' },
            ],
        };

        assert.deepEqual(watchedEntries(tree), [
            '.claude/skills 120000 1',
            '.cursor/module 160000 4',
            'AGENTS.md 100644 2',
        ]);
    });
});

describe('workflowChange', () => {
    it('passes when the head changes no watched file', async () => {
        const io = fakeIo(inputs);
        const { github, client } = setUp({
            [`${compare}&page=1`]: { files: plainFiles(2), total_commits: 1, commits: shas(1) },
        });

        await workflowChange(io, { client });

        assert.deepEqual(io.lines, ['PR #5 at head changes no workflow or agent configuration file.']);
        assert.deepEqual(github.writes, []);
    });

    it('passes a compare view without files', async () => {
        const io = fakeIo(inputs);
        const { client } = setUp({ [`${compare}&page=1`]: { total_commits: 0, commits: [] } });

        await workflowChange(io, { client });

        assert.deepEqual(io.lines, ['PR #5 at head changes no workflow or agent configuration file.']);
    });

    it('fails without a decision when the compare view is unreadable', async () => {
        for (const page of [null, '{"files":[{"filename":".github/wor', [], { files: 'x' }]) {
            const io = fakeIo(inputs);
            const { github, client } = setUp({ [`${compare}&page=1`]: page });

            await assert.rejects(workflowChange(io, { client }), {
                message: 'The compare view of base...head has no readable file list.',
            });
            assert.deepEqual(io.lines, []);
            assert.deepEqual(github.writes, []);
        }
    });

    it('labels the PR and lists the watched files and the commits that change them', async () => {
        const io = fakeIo(inputs);
        const { github, client } = setUp({
            [`${compare}&page=1`]: {
                files: [{ status: 'modified', filename: '.github/workflows/ci.yaml' }, ...plainFiles(1)],
                total_commits: 2,
                commits: shas(2),
            },
            'PAGES /repos/o/r/commits/c0?per_page=100': [commitPage('c0', [{ filename: '.github/workflows/ci.yaml' }])],
            'PAGES /repos/o/r/commits/c1?per_page=100': [commitPage('c1', plainFiles(1))],
        });

        await assert.rejects(workflowChange(io, { client }), {
            message: 'PR #5 at head changes workflow or agent configuration files. Review them before merging.',
        });

        assert.deepEqual(github.writes, ['POST /repos/o/r/labels', 'POST /repos/o/r/issues/5/labels']);
        assert.deepEqual(github.calls.find(call => call.path === '/repos/o/r/labels')?.payload, label);
        assert.equal(
            io.summaryText,
            [
                '## Workflow and agent configuration files changed',
                '',
                'Head: head',
                '',
                '```text',
                'modified .github/workflows/ci.yaml',
                '```',
                '',
                '## Commits that change them',
                '',
                '```text',
                'c0 (author dev, committer GitHub)',
                '```',
                '',
                "This PR's own workflow runs had access to the repository secrets,",
                'and the agent runs on its branch used its agent configuration.',
                'Review the change. If nobody expected it, rotate the secrets.',
                '',
            ].join('\n'),
        );
    });

    it('updates an existing label and ignores a failed label update', async () => {
        for (const patch of [{}, () => httpError(403)]) {
            const io = fakeIo(inputs);
            const { github, client } = setUp({
                [`${compare}&page=1`]: {
                    files: [{ status: 'added', filename: 'CLAUDE.md' }],
                    total_commits: 0,
                    commits: [],
                },
                'POST /repos/o/r/labels': () => httpError(422),
                'PATCH /repos/o/r/labels/workflow-change': patch,
            });

            await assert.rejects(workflowChange(io, { client }));

            assert.deepEqual(github.writes, [
                'POST /repos/o/r/labels',
                'PATCH /repos/o/r/labels/workflow-change',
                'POST /repos/o/r/issues/5/labels',
            ]);
            assert.ok(io.summaryText.includes('No checked commit changes a workflow or agent configuration file.'));
        }
    });

    it('fails when the PR cannot be labeled', async () => {
        const { client } = setUp({
            [`${compare}&page=1`]: {
                files: [{ status: 'added', filename: 'CLAUDE.md' }],
                total_commits: 0,
                commits: [],
            },
            'POST /repos/o/r/issues/5/labels': () => httpError(403, 'Forbidden'),
        });

        await assert.rejects(workflowChange(fakeIo(inputs), { client }), {
            message: 'GET /fake failed with HTTP 403: Forbidden',
        });
    });

    it('passes at the compare limit when each commit lists no watched file', async () => {
        const io = fakeIo(inputs);
        const { github, client } = setUp({
            [`${compare}&page=1`]: { files: plainFiles(300), total_commits: 1, commits: shas(1) },
            'PAGES /repos/o/r/commits/c0?per_page=100': [
                commitPage('c0', plainFiles(300)),
                commitPage('c0', plainFiles(10, 'x')),
            ],
        });

        await workflowChange(io, { client });

        assert.deepEqual(io.lines, [
            'PR #5 at head changes 300 or more files.',
            "Each commit's file list is complete, and none are workflow or agent configuration files.",
        ]);
        assert.deepEqual(github.writes, []);
    });

    it('passes at the compare limit when a later commit restored the watched paths', async () => {
        const io = fakeIo(inputs);
        const tree = { truncated: false, tree: [{ path: 'AGENTS.md', mode: '100644', type: 'blob', sha: 'a' }] };
        const { github, client } = setUp({
            [`${compare}&page=1`]: {
                files: plainFiles(300),
                total_commits: 2,
                commits: shas(2),
                merge_base_commit: { sha: 'mb' },
            },
            'PAGES /repos/o/r/commits/c0?per_page=100': [commitPage('c0', [{ filename: 'AGENTS.md' }])],
            'PAGES /repos/o/r/commits/c1?per_page=100': [
                { ...commitPage('c1', [{ filename: 'AGENTS.md' }]), committer: { login: 'web-flow' } },
            ],
            'GET /repos/o/r/git/commits/mb': { tree: { sha: 'tb' } },
            'GET /repos/o/r/git/commits/head': { tree: { sha: 'th' } },
            'GET /repos/o/r/git/trees/tb?recursive=1': tree,
            'GET /repos/o/r/git/trees/th?recursive=1': {
                ...tree,
                tree: [...tree.tree, { path: 'src/a.js', mode: '100644', type: 'blob', sha: 'b' }],
            },
        });

        await workflowChange(io, { client });

        assert.deepEqual(io.lines, [
            'PR #5 at head changes 300 or more files.',
            'Every watched path matches at the merge base mb and the event head.',
            'An earlier commit edited a watched path and a later commit restored it.',
        ]);
        assert.deepEqual(github.writes, []);
    });

    it('fails at the compare limit when the watched paths differ from the merge base', async () => {
        const io = fakeIo(inputs);
        const { client } = setUp({
            [`${compare}&page=1`]: {
                files: plainFiles(300),
                total_commits: 1,
                commits: shas(1),
                merge_base_commit: { sha: 'mb' },
            },
            'PAGES /repos/o/r/commits/c0?per_page=100': [
                { ...commitPage('c0', [{ filename: 'renovate.json' }]), author: null },
            ],
            'GET /repos/o/r/git/commits/mb': { tree: { sha: 'tb' } },
            'GET /repos/o/r/git/commits/head': { tree: { sha: 'th' } },
            'GET /repos/o/r/git/trees/tb?recursive=1': { tree: [] },
            'GET /repos/o/r/git/trees/th?recursive=1': {
                tree: [{ path: 'renovate.json', mode: '100644', type: 'blob', sha: 'r' }],
            },
        });

        await assert.rejects(workflowChange(io, { client }), {
            message: 'PR #5 at head changes workflow or agent configuration files. Review them before merging.',
        });
        assert.equal(
            io.summaryText,
            [
                '## File list may be incomplete',
                '',
                'Head: head',
                '',
                'The compare view lists 300 files, its limit, so it may omit files.',
                'Check the full diff of the PR by hand.',
                '',
                '## Commits that changed watched files',
                '',
                'The listed files of the head do not show these changes:',
                'a later commit may have reverted them, or the compare view omitted the files.',
                'Check whether a workflow or agent run used one of these revisions.',
                '',
                '```text',
                'c0 (author Dev, committer GitHub)',
                '```',
                '',
                'The listed files of the head change no workflow or agent configuration file.',
                'Check the full diff before merging.',
                '',
            ].join('\n'),
        );
    });

    /**
     * A PR at the compare limit with one commit that changes a watched path, and more routes.
     * @param {Record<string, any>} routes
     */
    function restored(routes) {
        return setUp({
            [`${compare}&page=1`]: {
                files: plainFiles(300),
                total_commits: 1,
                commits: shas(1),
                merge_base_commit: { sha: 'mb' },
            },
            'PAGES /repos/o/r/commits/c0?per_page=100': [commitPage('c0', [{ filename: '.agents/skills/a.md' }])],
            ...routes,
        });
    }

    it('fails when the trees of the merge base and the head cannot be compared', async () => {
        const commits = {
            'GET /repos/o/r/git/commits/mb': { tree: { sha: 'tb' } },
            'GET /repos/o/r/git/commits/head': { tree: { sha: 'th' } },
        };
        /** @param {string} sha */
        const treeOf = sha => `/repos/o/r/git/trees/${sha}?recursive=1`;
        /**
         * @param {any} base
         * @param {any} head
         */
        const trees = (base, head) => ({ [`GET ${treeOf('tb')}`]: base, [`GET ${treeOf('th')}`]: head });
        const cases = [
            [
                { [`${compare}&page=1`]: { files: plainFiles(300), total_commits: 1, commits: shas(1) } },
                '/repos/o/r/compare/base...head?per_page=100&page=1 (no merge_base_commit.sha)',
            ],
            [{ 'GET /repos/o/r/git/commits/mb': () => httpError(500) }, '/repos/o/r/git/commits/mb'],
            // The shell reads both commits before the trees.
            [
                {
                    'GET /repos/o/r/git/commits/mb': { tree: { sha: 'tb' } },
                    'GET /repos/o/r/git/commits/head': () => httpError(500),
                },
                '/repos/o/r/git/commits/head',
            ],
            [{ ...commits, 'GET /repos/o/r/git/trees/tb?recursive=1': () => httpError(500) }, treeOf('tb')],
            [{ ...commits, ...trees({ tree: [] }, () => httpError(500)) }, treeOf('th')],
            // Either truncated tree names the tree of the merge base, as the shell did.
            [{ ...commits, ...trees({ truncated: true, tree: [] }, { tree: [] }) }, `${treeOf('tb')} (truncated)`],
            [{ ...commits, ...trees({ tree: [] }, { truncated: true, tree: [] }) }, `${treeOf('tb')} (truncated)`],
            [{ ...commits, ...trees({ truncated: false }, { tree: [] }) }, treeOf('tb')],
            [{ ...commits, ...trees(null, { tree: [] }) }, treeOf('tb')],
            [{ ...commits, ...trees({ tree: [] }, { truncated: false }) }, treeOf('th')],
        ];
        for (const [routes, lookup] of cases) {
            const io = fakeIo(inputs);
            const { github, client } = restored(routes);

            await assert.rejects(workflowChange(io, { client }), {
                message: `Could not read ${lookup}. The workflow-change label was applied. Check the full diff before merging.`,
            });
            assert.ok(github.writes.includes('POST /repos/o/r/issues/5/labels'));
            assert.ok(io.summaryText.includes(`Could not read \`${lookup}\`.\nThe full diff could not be verified.`));
        }
    });

    it('fails when a compare page or a commit cannot be read', async () => {
        const cases = [
            [{ [`${compare}&page=2`]: () => httpError(502) }, '/repos/o/r/compare/base...head?per_page=100&page=2'],
            [
                {
                    [`${compare}&page=2`]: { commits: [] },
                    'PAGES /repos/o/r/commits/c0?per_page=100': () => httpError(502),
                },
                '/repos/o/r/commits/c0?per_page=100',
            ],
            // A commit page without a file list is a failed lookup: the label stays, and the summary names it.
            [
                {
                    [`${compare}&page=2`]: { commits: [] },
                    'PAGES /repos/o/r/commits/c0?per_page=100': [{ sha: 'c0' }],
                },
                '/repos/o/r/commits/c0?per_page=100',
            ],
            [
                {
                    [`${compare}&page=2`]: { commits: [] },
                    'PAGES /repos/o/r/commits/c0?per_page=100': [null],
                },
                '/repos/o/r/commits/c0?per_page=100',
            ],
        ];
        for (const [routes, lookup] of cases) {
            const io = fakeIo(inputs);
            const { github, client } = setUp({
                [`${compare}&page=1`]: { files: plainFiles(300), total_commits: 101, commits: shas(1) },
                ...routes,
            });

            await assert.rejects(workflowChange(io, { client }), {
                message: `Could not read ${lookup}. The workflow-change label was applied. Check the full diff before merging.`,
            });
            assert.ok(github.writes.includes('POST /repos/o/r/issues/5/labels'));
            assert.ok(io.summaryText.includes(`Could not read \`${lookup}\`.\nThe full diff could not be verified.`));
        }
    });

    it('fails when a commit lists 3000 files and when the PR has more commits than the job checks', async () => {
        const io = fakeIo(inputs);
        const routes = {
            [`${compare}&page=1`]: { files: plainFiles(300), total_commits: 260, commits: shas(100) },
            [`${compare}&page=2`]: { commits: shas(100, 100) },
            [`${compare}&page=3`]: { commits: shas(100, 200) },
        };
        for (let index = 0; index < 250; index++) {
            routes[`PAGES /repos/o/r/commits/c${index}?per_page=100`] = [
                commitPage(`c${index}`, index === 7 ? plainFiles(3000) : []),
            ];
        }
        const { client } = setUp(routes);

        await assert.rejects(workflowChange(io, { client }), {
            message:
                'PR #5 at head changes 300 or more files, and the full diff could not be verified. '
                + 'Check it for workflow or agent configuration changes before merging.',
        });
        const summary = io.summaryText;
        assert.ok(summary.includes('No checked commit lists a change to a workflow or agent configuration file.'));
        assert.ok(
            summary.includes(
                'These commits list 3000 files, the limit of the commit API, so they may omit files.\nCheck their full diffs by hand.\n\n```text\nc7\n```',
            ),
        );
        assert.ok(
            summary.includes(
                'The PR has 260 commits, and the job checked only the first 250.\nCheck the other commits by hand.',
            ),
        );
    });

    it('does not pass a PR without commits at the compare limit', async () => {
        const { client } = setUp({ [`${compare}&page=1`]: { files: plainFiles(300), total_commits: 0, commits: [] } });

        await assert.rejects(workflowChange(fakeIo(inputs), { client }), {
            message: /changes 300 or more files, and the full diff could not be verified/u,
        });
    });
});

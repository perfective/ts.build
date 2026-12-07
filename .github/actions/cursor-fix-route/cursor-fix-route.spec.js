import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { marker } from '../cursor-review/cursor-review.js';
import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { cursorFixRoute, interval } from './cursor-fix-route.js';

const sha = 'abcdef0123456789abcdef0123456789abcdef01';
const other = 'f'.repeat(40);
const requestedAt = '2026-12-01T00:00:00Z';
/** One hour after the request: Cursor is quiet. */
const later = Date.parse('2026-12-01T01:00:00Z');

/**
 * @param {object} [options]
 * @param {string} [options.login]
 * @param {string} [options.branch]
 * @param {string} [options.state]
 * @param {string} [options.head]
 * @param {string | null} [options.repo]
 */
function pr({ login = 'claude[bot]', branch = 'feature/issue-12-fix', state = 'open', head = sha, repo = 'o/r' } = {}) {
    return {
        state,
        user: { login },
        head: { ref: branch, sha: head, repo: repo === null ? null : { full_name: repo } },
    };
}

/** @param {number} round */
function roundMarker(round) {
    return {
        user: { login: 'github-actions[bot]', type: 'Bot' },
        body: `<!-- cursor-fix-round: ${round} ${other} -->`,
    };
}

const request = {
    user: { login: 'm', type: 'User' },
    author_association: 'OWNER',
    body: `@cursoragent review\n${marker(sha)}`,
    created_at: requestedAt,
};

const acknowledgement = {
    user: { login: 'cursor[bot]', type: 'Bot' },
    body: 'Taking a look!',
    updated_at: '2026-12-01T00:00:30Z',
};

/** @param {{ id: string, nodes: object[] }[]} threads */
function graphql(threads) {
    return () => ({
        repository: {
            pullRequest: {
                reviewThreads: {
                    nodes: threads.map(({ id, nodes }) => ({
                        id,
                        isResolved: false,
                        path: 'a.js',
                        line: 1,
                        comments: {
                            pageInfo: { hasNextPage: false },
                            nodes: [
                                {
                                    databaseId: 1,
                                    author: { __typename: 'Bot', login: 'cursor' },
                                    body: 'Bug.',
                                    originalCommit: { oid: sha },
                                },
                                ...nodes,
                            ],
                        },
                    })),
                },
            },
        },
    });
}

/**
 * @param {object} [options]
 * @param {object[]} [options.pulls] The PR on each read; the last one repeats.
 * @param {object[]} [options.comments] The issue comments.
 * @param {Record<string, any>} [options.routes]
 * @param {Record<string, string>} [options.inputs]
 * @param {() => number} [options.now]
 */
async function route({
    pulls = [pr()],
    comments = [request, acknowledgement],
    routes = {},
    inputs = {},
    now = () => later,
} = {}) {
    const queue = [...pulls];
    const github = fakeGitHub({
        'GET /repos/o/r/pulls/7': () => (queue.length > 1 ? queue.shift() : queue[0]),
        'PAGES /repos/o/r/issues/7/comments?per_page=100': [comments],
        'PAGES /repos/o/r/pulls/7/reviews?per_page=100': [[{ user: { login: 'cursor[bot]' }, submitted_at: null }]],
        'PAGES /repos/o/r/pulls/7/comments?per_page=100': [
            [{ user: { login: 'cursor[bot]' }, updated_at: '2026-12-01T00:01:00Z' }, { user: null }],
        ],
        'graphql': graphql([{ id: 'a', nodes: [] }]),
        ...routes,
    });
    const io = fakeIo({
        'token': 'job',
        'repository': 'o/r',
        'pr': '7',
        'comment-body': `Reviewed ${sha.slice(0, 7)}.`,
        'comment-created-at': '2026-12-01T00:00:06Z',
        ...inputs,
    });
    /** @type {number[]} */
    const sleeps = [];
    /** @type {Error | null} */
    let error = null;
    try {
        await cursorFixRoute(io, { client: () => github, sleep: async ms => void sleeps.push(ms), now });
    } catch (caught) {
        error = /** @type {Error} */ (caught);
    }
    return { io, sleeps, error, github };
}

describe('cursorFixRoute', () => {
    it('starts fix round 1 on a Claude issue PR', async () => {
        const { io, sleeps, error } = await route();

        assert.equal(error, null);
        assert.deepEqual(sleeps, []);
        assert.deepEqual(io.outputs, {
            action: 'fix',
            pr: '7',
            branch: 'feature/issue-12-fix',
            sha,
            kind: 'issue',
            issue: '12',
            lock: '12',
            round: '1',
        });
        assert.deepEqual(io.lines, [`Round 1 for ${sha}: 1 open findings, action fix.`]);
    });

    it('reports on round 3 of a Renovate PR after Dependency Review finishes', async () => {
        const runs = [{ workflow_runs: [{ status: 'in_progress' }, { status: 'completed' }] }, { workflow_runs: [] }];
        const { io, sleeps } = await route({
            pulls: [pr({ login: 'renovate[bot]', branch: 'renovate/x' })],
            comments: [request, roundMarker(1), roundMarker(2)],
            routes: {
                [`GET /repos/o/r/actions/workflows/dependency-review.yaml/runs?head_sha=${sha}`]: () => runs.shift(),
            },
            inputs: { 'comment-body': 'Taking a while.' },
        });

        assert.deepEqual(sleeps, [interval]);
        assert.deepEqual(io.outputs, {
            action: 'report',
            pr: '7',
            branch: 'renovate/x',
            sha,
            kind: 'dependency',
            issue: '',
            lock: '7',
            round: '3',
        });
    });

    it('lets a Renovate fix wait in the lock behind an active Dependency Review', async () => {
        const { io, sleeps } = await route({
            pulls: [pr({ login: 'renovate[bot]', branch: 'renovate/x' })],
            routes: {
                [`GET /repos/o/r/actions/workflows/dependency-review.yaml/runs?head_sha=${sha}`]: {
                    workflow_runs: [{ status: 'queued' }],
                },
            },
        });

        // As the shell loop: a wait after each of the 60 reads, also the last one.
        assert.equal(sleeps.length, 60);
        assert.equal(io.lines[0], `Dependency Review is still active on ${sha}. The fix job waits for it in the lock.`);
        assert.equal(io.outputs.action, 'fix');
    });

    it('stops when Dependency Review pushed during the last wait', async () => {
        const { io, sleeps } = await route({
            pulls: [
                pr({ login: 'renovate[bot]', branch: 'renovate/x' }),
                pr({ login: 'renovate[bot]', branch: 'renovate/x' }),
                pr({ head: other }),
            ],
            routes: {
                [`GET /repos/o/r/actions/workflows/dependency-review.yaml/runs?head_sha=${sha}`]: {
                    workflow_runs: [{ status: 'in_progress' }],
                },
            },
        });

        assert.equal(sleeps.length, 60);
        assert.deepEqual(io.lines, [
            `Dependency Review is still active on ${sha}. The fix job waits for it in the lock.`,
            `Dependency Review pushed ${other}. A new review follows.`,
        ]);
        assert.deepEqual(io.outputs, { action: 'none' });
    });

    it('stops when Dependency Review pushed', async () => {
        const { io } = await route({
            pulls: [
                pr({ login: 'renovate[bot]', branch: 'renovate/x' }),
                pr({ login: 'renovate[bot]', branch: 'renovate/x' }),
                pr({ head: other }),
            ],
            routes: {
                [`GET /repos/o/r/actions/workflows/dependency-review.yaml/runs?head_sha=${sha}`]: { workflow_runs: [] },
            },
        });

        assert.deepEqual(io.lines, [`Dependency Review pushed ${other}. A new review follows.`]);
        assert.deepEqual(io.outputs, { action: 'none' });
    });

    it('does nothing for a PR that is closed, from a fork, or not from a bot', async () => {
        for (const [pull, message] of /** @type {const} */ ([
            [pr({ state: 'closed' }), 'PR #7 is not open.'],
            [pr({ repo: null }), 'PR #7 is not from a branch in this repository.'],
            [pr({ repo: 'fork/r' }), 'PR #7 is not from a branch in this repository.'],
            [pr({ login: 'm' }), 'PR #7 is not a Renovate PR or a Claude issue PR.'],
            // The PR of a deleted account has no user.
            [{ ...pr(), user: null }, 'PR #7 is not a Renovate PR or a Claude issue PR.'],
            [pr({ login: 'renovate[bot]' }), 'PR #7 is not a Renovate PR or a Claude issue PR.'],
            [pr({ branch: 'feature/x' }), 'PR #7 is not a Renovate PR or a Claude issue PR.'],
        ])) {
            const { io } = await route({ pulls: [pull] });

            assert.deepEqual(io.lines, [message]);
            assert.deepEqual(io.outputs, { action: 'none' });
        }
    });

    it('does nothing for a result of another head', async () => {
        assert.deepEqual((await route({ inputs: { 'comment-body': 'Reviewed 1234567.' } })).io.lines, [
            `The Cursor result is for 1234567, but the head is ${sha}.`,
        ]);
        assert.deepEqual(
            (
                await route({
                    comments: [
                        { ...request, author_association: 'CONTRIBUTOR' },
                        { ...request, user: null },
                        { ...request, body: null },
                    ],
                })
            ).io.lines,
            [`No Cursor Review request for ${sha}. The Cursor result is for another head.`],
        );
        assert.deepEqual((await route({ inputs: { 'comment-created-at': '2026-11-30T23:59:59Z' } })).io.lines, [
            `The Cursor result came before the request for ${sha}. It is for an older head.`,
        ]);
    });

    it('waits until Cursor is quiet for 3 minutes', async () => {
        const times = [Date.parse('2026-12-01T00:02:00Z'), later];
        const { io, sleeps } = await route({ now: () => /** @type {number} */ (times.shift()) });

        assert.deepEqual(sleeps, [interval]);
        assert.equal(io.outputs.action, 'fix');
    });

    it('stops when the head moves or the PR closes during the wait', async () => {
        const busy = () => Date.parse('2026-12-01T00:02:00Z');

        assert.deepEqual((await route({ pulls: [pr(), pr({ head: other })], now: busy })).io.lines, [
            `The head moved to ${other} during the wait. Its Cursor result starts a new run.`,
        ]);
        assert.deepEqual((await route({ pulls: [pr(), pr({ state: 'closed' })], now: busy })).io.lines, [
            'PR #7 is not open.',
        ]);
    });

    it('fails when Cursor is still active after 20 minutes', async () => {
        const { error, sleeps } = await route({ now: () => Date.parse('2026-12-01T00:02:00Z') });

        assert.equal(sleeps.length, 40);
        assert.equal(
            error?.message,
            `Cursor is still active on PR #7 after 20 minutes, and the head is still ${sha}. Rerun this job when Cursor is done, or check the open Cursor threads.`,
        );
    });

    it('does nothing after a round or a report for the head', async () => {
        const { io } = await route({
            comments: [
                request,
                { user: { login: 'github-actions[bot]', type: 'Bot' }, body: `<!-- cursor-fix-report: ${sha} -->` },
            ],
        });

        assert.deepEqual(io.lines, [`A fix round or a report for ${sha} already ran.`]);
    });

    it('does nothing when every finding waits for the maintainer', async () => {
        const waiting = {
            databaseId: 2,
            author: { __typename: 'Bot', login: 'github-actions' },
            body: '**NEEDS HUMAN**',
        };
        const { io } = await route({ routes: { graphql: graphql([{ id: 'a', nodes: [waiting] }]) } });

        assert.deepEqual(io.lines, [`No open Cursor findings on ${sha}.`]);
    });
});

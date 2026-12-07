import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo, httpError } from '../lib/testing.js';
import { approvedList, hasLabel, isRelease, issueQuery, issueQueue, queueState, timelineQuery } from './issue-queue.js';

const repo = 'o/r';
const inputs = {
    'token': 'job',
    'queue-token': 'pat',
    'repository': repo,
    'action': 'labeled',
    'number': '10',
    'sender': 'maintainer',
    'package-name': '@perfective/build',
};

/**
 * @param {number} number
 * @param {object} [options]
 * @param {string} [options.state]
 * @param {string[]} [options.labels]
 * @param {string} [options.title]
 * @param {string} [options.repository]
 */
function sub(number, { state = 'OPEN', labels = [], title = `Task ${number}`, repository = repo } = {}) {
    return {
        number,
        state,
        title,
        repository: { nameWithOwner: repository },
        labels: { nodes: labels.map(name => ({ name })) },
    };
}

/**
 * @param {ReturnType<typeof sub>[]} subIssues
 * @param {object} [options]
 * @param {string} [options.state]
 * @param {string[]} [options.labels]
 */
function parentIssue(subIssues, { state = 'OPEN', labels = ['Claude-Queue'] } = {}) {
    return {
        number: 10,
        state,
        labels: { nodes: labels.map(name => ({ name })) },
        parent: null,
        subIssues: { nodes: subIssues },
    };
}

/**
 * @param {string} body
 * @param {string} at
 * @param {number} [id]
 * @param {string} [login]
 */
function botComment(body, at, id = 1, login = 'github-actions[bot]') {
    return { id, body, created_at: at, user: { login } };
}

const labelEvent = {
    __typename: 'LabeledEvent',
    createdAt: '2026-12-01T10:00:00Z',
    actor: { login: 'maintainer' },
    label: { name: 'claude-queue' },
};

/**
 * @param {object} options
 * @param {Record<number, any>} options.issues The issues by number.
 * @param {any[]} [options.comments]
 * @param {any[]} [options.events]
 * @param {any} [options.permission]
 */
function setUp({ issues, comments = [], events = [labelEvent], permission = { permission: 'write' } }) {
    let next = 100;
    const github = fakeGitHub({
        'GET /repos/o/r/collaborators/maintainer/permission':
            typeof permission === 'function' ? permission : () => permission,
        'PAGES /repos/o/r/issues/10/comments?per_page=100': [comments],
        'POST /repos/o/r/issues/10/comments': () => ({ id: next++ }),
        'graphql': (/** @type {string} */ query, /** @type {any} */ variables) => {
            assert.deepEqual([variables.owner, variables.name], ['o', 'r']);
            if (query === timelineQuery) {
                return { repository: { issue: { timelineItems: { nodes: events } } } };
            }
            assert.equal(query, issueQuery);
            return { repository: { issue: issues[variables.number] } };
        },
    });
    const pat = fakeGitHub({ 'POST /repos/o/r/issues/1/labels': {}, 'POST /repos/o/r/issues/2/labels': {} });
    const client = /** @param {string} token */ token => (token === 'pat' ? pat : github);
    return { github, pat, client };
}

/**
 * The bodies of the posted comments.
 * @param {ReturnType<typeof fakeGitHub>} github
 */
function posted(github) {
    return github.calls.filter(call => call.method === 'POST').map(call => /** @type {any} */ (call.payload).body);
}

describe('helpers', () => {
    it('match labels without case', () => {
        assert.equal(hasLabel(sub(1, { labels: ['CLAUDE'] }), 'claude'), true);
        assert.equal(hasLabel(sub(1), 'claude'), false);
    });

    it('find the queue state', () => {
        assert.equal(queueState(sub(1, { state: 'CLOSED', labels: ['claude'] })), 'closed');
        assert.equal(queueState(sub(1, { labels: ['claude'] })), 'running');
        assert.equal(queueState(sub(1)), 'open');
    });

    it('find release issues by label or title', () => {
        assert.equal(isRelease(sub(1, { labels: ['Release'] }), '@perfective/build'), true);
        assert.equal(isRelease(sub(1, { title: 'Release @Perfective/Build v1.0.0' }), '@perfective/build'), true);
        assert.equal(isRelease(sub(1, { title: 'Release notes' }), '@perfective/build'), false);
    });

    it('read the approved list', () => {
        assert.equal(approvedList('x <!-- issue-queue-approved: 1 2 3 -->'), '1 2 3');
        assert.equal(approvedList('nothing'), '');
    });
});

describe('issueQueue', () => {
    it('fails without the queue token', async () => {
        await assert.rejects(issueQueue(fakeIo({ ...inputs, 'queue-token': '' }), setUp({ issues: {} })), {
            message: 'The issue-queue environment has no ISSUE_QUEUE_TOKEN secret.',
        });
    });

    it('stops when the sender has no write access', async () => {
        for (const permission of [{ permission: 'read' }, () => httpError(404)]) {
            const io = fakeIo(inputs);
            const { github } = setUp({ issues: {}, permission });

            await issueQueue(io, { client: () => github });

            assert.deepEqual(io.lines, ['maintainer has no write access, so the queue does not move.']);
        }
    });

    it('fails when the permission cannot be read', async () => {
        const { client } = setUp({ issues: {}, permission: () => httpError(500, 'Server Error') });

        await assert.rejects(issueQueue(fakeIo(inputs), { client }), {
            message: 'Could not read the permission of maintainer: GET /fake failed with HTTP 500: Server Error',
        });
    });

    it('stops when a closed issue has no parent in the repository', async () => {
        for (const parent of [null, { number: 10, repository: { nameWithOwner: 'o/other' } }]) {
            const io = fakeIo({ ...inputs, action: 'closed', number: '2' });
            const { client } = setUp({ issues: { 2: { ...sub(2), parent } } });

            await issueQueue(io, { client });

            assert.deepEqual(io.lines, ['Issue #2 has no parent issue in o/r.']);
        }
    });

    it('stops when a closed issue is gone', async () => {
        const io = fakeIo({ ...inputs, action: 'closed', number: '2' });
        const { client } = setUp({ issues: { 2: null } });

        await issueQueue(io, { client });

        assert.deepEqual(io.lines, ['Issue #2 is no longer in o/r.']);
    });

    it('stops when the parent is not an open queue', async () => {
        for (const options of [{ state: 'CLOSED' }, { labels: ['claude'] }]) {
            const io = fakeIo(inputs);
            const { client } = setUp({ issues: { 10: parentIssue([sub(1)], options) } });

            await issueQueue(io, { client });

            assert.deepEqual(io.lines, ['Issue #10 is not an open issue with the claude-queue label.']);
        }
    });

    it('stops when the parent is gone', async () => {
        const io = fakeIo(inputs);
        const { client } = setUp({ issues: { 10: null } });

        await issueQueue(io, { client });

        assert.deepEqual(io.lines, ['Issue #10 is not an open issue with the claude-queue label.']);
    });

    it('stops once with a notice when a sub-issue is in another repository', async () => {
        const io = fakeIo(inputs);
        const { github, client } = setUp({ issues: { 10: parentIssue([sub(1), sub(2, { repository: 'o/other' })]) } });

        await issueQueue(io, { client });

        assert.deepEqual(io.lines, ['Issue #10 has sub-issues in another repository.']);
        assert.deepEqual(posted(github), [
            'Some sub-issues are in another repository, so the queue does not move.\n'
                + 'Remove them from the sub-issues, and then remove the claude-queue label and add it again.\n\n'
                + '*Posted by GitHub Actions (Issue Queue workflow)*\n\n<!-- issue-queue-foreign: 1 2 -->',
        ]);
    });

    it('does not repeat a notice of this workflow, but ignores the markers of others', async () => {
        const io = fakeIo(inputs);
        // A comment of a deleted account has no user.
        const comments = [
            { id: 2, body: 'x', created_at: '2026-12-01T00:00:00Z', user: null },
            botComment('<!-- issue-queue-foreign: 1 -->', '2026-12-01T00:00:00Z'),
        ];
        const { github, client } = setUp({
            issues: { 10: parentIssue([sub(1, { repository: 'o/other' })]) },
            comments,
        });

        await issueQueue(io, { client });

        assert.deepEqual(posted(github), []);

        const other = setUp({
            issues: { 10: parentIssue([sub(1, { repository: 'o/other' })]) },
            comments: [botComment('<!-- issue-queue-foreign: 1 -->', '2026-12-01T00:00:00Z', 1, 'someone')],
        });
        await issueQueue(fakeIo(inputs), { client: other.client });

        assert.equal(posted(other.github).length, 1);
    });

    it('stops a label event without sub-issues', async () => {
        const io = fakeIo(inputs);
        const { client } = setUp({ issues: { 10: parentIssue([]) } });

        await issueQueue(io, { client });

        assert.deepEqual(io.lines, ['Issue #10 has no sub-issues.']);
    });

    it('fails when the timeline has no label event by the sender', async () => {
        const events = [
            { ...labelEvent, actor: { login: 'other' } },
            { ...labelEvent, actor: null },
            { ...labelEvent, label: { name: 'claude' } },
            { __typename: 'SubIssueAddedEvent', createdAt: '2026-12-01T09:00:00Z' },
        ];
        const { client } = setUp({ issues: { 10: parentIssue([sub(1)]) }, events });

        await assert.rejects(issueQueue(fakeIo(inputs), { client }), {
            message: 'The timeline of #10 has no claude-queue label event by maintainer.',
        });
    });

    it('stops when the sub-issues changed at or after the label event', async () => {
        const io = fakeIo(inputs);
        const events = [labelEvent, { __typename: 'SubIssueRemovedEvent', createdAt: labelEvent.createdAt }];
        const { github, client } = setUp({ issues: { 10: parentIssue([sub(1)]) }, events });

        await issueQueue(io, { client });

        assert.deepEqual(io.lines, ['The sub-issues of #10 changed after the label event.']);
        assert.ok(posted(github)[0].endsWith('<!-- issue-queue-unconfirmed: 2026-12-01T10:00:00Z -->'));
    });

    it('approves the list and labels the first open sub-issue with the queue token', async () => {
        const io = fakeIo(inputs);
        const events = [{ __typename: 'SubIssueAddedEvent', createdAt: '2026-12-01T09:00:00Z' }, labelEvent];
        const { github, pat, client } = setUp({
            issues: { 10: parentIssue([sub(1, { state: 'CLOSED' }), sub(2), sub(3)]) },
            events,
        });

        await issueQueue(io, { client });

        assert.deepEqual(posted(github), [
            'maintainer started the queue: #1, #2, #3.\n\n*Posted by GitHub Actions (Issue Queue workflow)*\n\n'
                + '<!-- issue-queue-approved: 1 2 3 -->',
            'Started #2 (2 of 3).\n\n*Posted by GitHub Actions (Issue Queue workflow)*\n\n<!-- issue-queue-started: 2 -->',
        ]);
        assert.deepEqual(pat.calls, [
            { method: 'POST', path: '/repos/o/r/issues/2/labels', payload: { labels: ['claude'] } },
        ]);
        assert.deepEqual(io.lines, ['Added the claude label to #2 (2 of 3 in #10).']);
    });

    it('reuses the approval of a retried label event', async () => {
        const io = fakeIo(inputs);
        const comments = [
            botComment('<!-- issue-queue-approved: 9 -->', '2026-12-01T09:59:59Z', 5),
            botComment('<!-- issue-queue-approved: 1 2 -->', '2026-12-01T10:00:01Z', 6),
        ];
        const { github, client } = setUp({ issues: { 10: parentIssue([sub(1), sub(2)]) }, comments });

        await issueQueue(io, { client });

        assert.ok(!posted(github).some(body => body.includes('issue-queue-approved')));
        assert.deepEqual(io.lines, ['Added the claude label to #1 (1 of 2 in #10).']);
    });

    it('stops a closed event without an approved queue', async () => {
        const io = fakeIo({ ...inputs, action: 'closed', number: '1' });
        const { client } = setUp({
            issues: {
                1: { ...sub(1), parent: { number: 10, repository: { nameWithOwner: repo } } },
                10: parentIssue([sub(1)]),
            },
        });

        await issueQueue(io, { client });

        assert.deepEqual(io.lines, ['Issue #10 has no approved queue.']);
    });

    /**
     * A closed event of sub-issue 1 with the last approval `1 2`.
     * @param {ReturnType<typeof sub>[]} subIssues
     * @param {any[]} [extra] More comments.
     */
    function closedEvent(subIssues, extra = []) {
        const io = fakeIo({ ...inputs, action: 'closed', number: '1' });
        const comments = [
            botComment('<!-- issue-queue-approved: 7 -->', '2026-12-01T08:00:00Z', 3),
            botComment('<!-- issue-queue-approved: 1 2 -->', '2026-12-01T09:00:00Z', 4),
            ...extra,
        ];
        const setup = setUp({
            issues: {
                1: { ...sub(1), parent: { number: 10, repository: { nameWithOwner: repo } } },
                10: parentIssue(subIssues),
            },
            comments,
        });
        return { io, ...setup };
    }

    it('stops when the sub-issues changed after the approval', async () => {
        const { io, github, client } = closedEvent([sub(1, { state: 'CLOSED' }), sub(2), sub(3)]);

        await issueQueue(io, { client });

        assert.deepEqual(io.lines, ['The sub-issues of #10 changed after the approval.']);
        assert.ok(posted(github)[0].endsWith('<!-- issue-queue-changed: 4 -->'));
    });

    it('waits for a running sub-issue and posts its missing start notice', async () => {
        const { io, github, client } = closedEvent([sub(1, { state: 'CLOSED' }), sub(2, { labels: ['claude'] })]);

        await issueQueue(io, { client });

        assert.deepEqual(io.lines, ['Sub-issue #2 of #10 is still open with the claude label.']);
        assert.ok(posted(github)[0].startsWith('Started #2 (2 of 2).'));
    });

    it('does not start a release issue', async () => {
        const { io, github, pat, client } = closedEvent([
            sub(1, { state: 'CLOSED' }),
            sub(2, { title: 'Release @perfective/build v1.0.0' }),
        ]);

        await issueQueue(io, { client });

        assert.deepEqual(io.lines, ['Sub-issue #2 of #10 is a release issue.']);
        assert.ok(posted(github)[0].endsWith('<!-- issue-queue-release: 2 -->'));
        assert.deepEqual(pat.calls, []);
    });

    it('reports a finished queue once', async () => {
        const done = closedEvent([sub(1, { state: 'CLOSED' }), sub(2, { state: 'CLOSED' })]);

        await issueQueue(done.io, { client: done.client });

        assert.deepEqual(done.io.lines, ['The queue of #10 is done.']);
        assert.deepEqual(posted(done.github), [
            'All 2 sub-issues are closed. The tasks that remain on this issue are for the maintainer.\n\n'
                + '*Posted by GitHub Actions (Issue Queue workflow)*\n\n<!-- issue-queue-done: 4 -->',
        ]);

        const again = closedEvent(
            [sub(1, { state: 'CLOSED' }), sub(2, { state: 'CLOSED' })],
            [botComment('<!-- issue-queue-done: 4 -->', '2026-12-01T11:00:00Z', 8)],
        );
        await issueQueue(again.io, { client: again.client });

        assert.deepEqual(posted(again.github), []);
    });
});

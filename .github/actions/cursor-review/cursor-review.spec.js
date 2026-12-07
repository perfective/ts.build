import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeGitHub, fakeIo } from '../lib/testing.js';
import { cursorReview, delays, marker, mention, requestBody, reviewedSha } from './cursor-review.js';

const sha = 'abcdef0123456789abcdef0123456789abcdef01';
const comments = 'PAGES /repos/o/r/issues/7/comments?per_page=100';
const inputs = { 'token': 'job', 'review-token': 'pat', 'repository': 'o/r', 'number': '7', 'sha': sha };

/**
 * @param {string} login
 * @param {string} body
 * @param {string} at
 */
function comment(login, body, at) {
    return { user: { login }, body, created_at: at };
}

const request = comment('maintainer', `@cursoragent review\n\n${marker(sha)}`, '2026-12-01T10:00:00Z');

/**
 * @param {any[][]} reads The comment pages of each read, in order.
 * @param {Record<string, any>} [userRoutes]
 */
function setUp(reads, userRoutes = {}) {
    const github = fakeGitHub({ [comments]: () => [reads.shift() ?? []] });
    const user = fakeGitHub({ 'GET /user': { login: 'maintainer' }, ...userRoutes });
    /** @type {number[]} */
    const sleeps = [];
    const dependencies = {
        client: /** @param {string} token */ token => (token === 'pat' ? user : github),
        sleep: /** @param {number} ms */ async ms => sleeps.push(ms),
        now: () => Date.parse('2026-12-07T00:00:00Z'),
    };
    return { github, user, sleeps, dependencies };
}

describe('mention', () => {
    it('is @cursoragent before 2026-12-07 (UTC) and @build from that date', () => {
        assert.equal(mention(Date.parse('2026-12-06T23:59:59Z')), '@cursoragent');
        assert.equal(mention(Date.parse('2026-12-07T00:00:00Z')), '@build');
        assert.equal(mention(Date.parse('2027-01-01T00:00:00Z')), '@build');
    });
});

describe('requestBody', () => {
    it('starts with the mention, names the head, and ends with the marker', () => {
        const body = requestBody(sha, '@build');

        assert.ok(body.startsWith('@build review\n\nThis is a review-only request for head abcdef01'));
        assert.ok(body.includes(`Start the summary with "Reviewed ${sha}."`));
        assert.ok(
            body.endsWith(`*Posted by GitHub Actions (Cursor Review workflow)*\n\n<!-- cursor-review: ${sha} -->`),
        );
    });
});

describe('reviewedSha', () => {
    it('reads the SHA of a summary in lower case', () => {
        assert.equal(reviewedSha('Reviewed ABCDEF0.'), 'abcdef0');
        assert.equal(reviewedSha('**Reviewed** `abcdef0123`'), 'abcdef0123');
    });

    it('needs a SHA of 7 to 40 characters at the start, before a character that is not a letter or a digit', () => {
        assert.equal(reviewedSha('Reviewed abcdef0_x'), 'abcdef0');
        assert.equal(reviewedSha('Reviewed abcdef0x'), null);
        assert.equal(reviewedSha('Reviewed abc12'), null);
        assert.equal(reviewedSha('I Reviewed abcdef0'), null);
        assert.equal(reviewedSha(null), null);
        assert.equal(reviewedSha(undefined), null);
    });
});

describe('delays', () => {
    it('lists the Cursor comments after the request that do not name another head', () => {
        const list = [
            comment('cursor[bot]', 'Reviewed 1111111.', '2026-12-01T10:00:05Z'),
            comment('cursor[bot]', 'Working on it', '2026-12-01T10:00:40Z'),
            comment('cursor[bot]', 'Reviewed ABCDEF0.', '2026-12-01T10:00:20Z'),
            comment('cursor[bot]', 'Earlier', '2026-12-01T09:59:59Z'),
            comment('someone', 'Reviewed abcdef0.', '2026-12-01T10:00:01Z'),
            // A comment of a deleted account has no user.
            { user: null, body: 'Reviewed abcdef0.', created_at: '2026-12-01T10:00:02Z' },
        ];

        assert.deepEqual(delays(list, sha, '2026-12-01T10:00:00Z'), [20, 40]);
    });

    it('reads a comment without a body', () => {
        assert.deepEqual(
            delays(
                [{ user: { login: 'cursor[bot]' }, created_at: '2026-12-01T10:00:03Z' }],
                sha,
                '2026-12-01T10:00:00Z',
            ),
            [3],
        );
    });
});

describe('cursorReview', () => {
    it('fails without the review token', async () => {
        const { dependencies } = setUp([]);

        await assert.rejects(cursorReview(fakeIo({ ...inputs, 'review-token': '' }), dependencies), {
            message: 'The cursor-review environment has no CURSOR_REVIEW_TOKEN secret.',
        });
    });

    it('fails when the owner of the token is unknown', async () => {
        for (const answer of [{ login: '' }, null]) {
            const { dependencies } = setUp([], { 'GET /user': answer });

            await assert.rejects(cursorReview(fakeIo(inputs), dependencies), {
                message: 'Cannot read the owner of CURSOR_REVIEW_TOKEN.',
            });
        }
    });

    it('posts the request with the review token and waits for the answer', async () => {
        const { user, sleeps, dependencies } = setUp(
            [
                [comment('someone', marker(sha), '2026-12-01T09:00:00Z')],
                [],
                [comment('cursor[bot]', 'On it', '2026-12-01T10:00:06Z')],
            ],
            { 'POST /repos/o/r/issues/7/comments': { created_at: '2026-12-01T10:00:00Z' } },
        );
        const io = fakeIo(inputs);

        await cursorReview(io, dependencies);

        assert.deepEqual(user.writes, ['POST /repos/o/r/issues/7/comments']);
        assert.deepEqual(user.calls[1].payload, { body: requestBody(sha, '@build') });
        assert.deepEqual(sleeps, [5000]);
        assert.deepEqual(io.lines, [
            `Requested the Cursor review for ${sha} at 2026-12-01T10:00:00Z.`,
            'Cursor acknowledged the review request.',
        ]);
    });

    it('fails without a request when the comment history is not a list', async () => {
        const { user, dependencies } = setUp([/** @type {any} */ ({ message: 'unexpected' })]);

        await assert.rejects(cursorReview(fakeIo(inputs), dependencies), {
            message: `GET ${comments.slice('PAGES '.length)} failed with HTTP 200: a page of the list is not an array`,
        });
        assert.deepEqual(user.writes, []);
    });

    it('reuses a request of the token owner', async () => {
        const deleted = { user: null, body: marker(sha), created_at: '2026-12-01T09:00:00Z' };
        const { user, sleeps, dependencies } = setUp([
            [deleted, request],
            [deleted, request, comment('cursor[bot]', 'On it', '2026-12-01T10:00:30Z')],
        ]);
        const io = fakeIo(inputs);

        await cursorReview(io, dependencies);

        assert.deepEqual(user.writes, []);
        assert.deepEqual(sleeps, []);
        assert.equal(io.lines[0], `The review for ${sha} was already requested at 2026-12-01T10:00:00Z.`);
    });

    it('fails when Cursor answers late', async () => {
        const late = [request, comment('cursor[bot]', 'On it', '2026-12-01T10:00:31Z')];
        const { sleeps, dependencies } = setUp([[request], ...Array.from({ length: 9 }, () => late)]);

        await assert.rejects(cursorReview(fakeIo(inputs), dependencies), {
            message:
                'No Cursor answer within 30 seconds. The first Cursor comment after the request came after 31 seconds. '
                + 'A rerun uses the same request: to request again, delete the request comment and rerun.',
        });
        assert.equal(sleeps.length, 8);
    });

    it('fails when Cursor does not answer', async () => {
        const { dependencies } = setUp([[{ ...request, body: null }, request]]);

        await assert.rejects(cursorReview(fakeIo(inputs), dependencies), {
            message: 'Cursor did not acknowledge the review request within 30 seconds.',
        });
    });
});

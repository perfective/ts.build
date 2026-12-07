import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { fakeGitHub, fakeIo, httpError } from '../lib/testing.js';
import { cursorFixReplies, isReplies, mentionsAgent } from './cursor-fix-replies.js';

const signed = '\n\n*Written by Claude (Cursor Fix workflow)*';
const posted = '*Posted by GitHub Actions (Cursor Fix workflow)*';

describe('isReplies', () => {
    it('accepts an array of replies with a number ID and a body of 1 to 10000 characters', () => {
        assert.equal(isReplies([]), true);
        assert.equal(isReplies([{ comment_id: 1, body: 'x'.repeat(10_000) }]), true);
        assert.equal(isReplies({}), false);
        assert.equal(isReplies([null]), false);
        assert.equal(isReplies([{ comment_id: '1', body: 'x' }]), false);
        assert.equal(isReplies([{ comment_id: 1, body: '' }]), false);
        assert.equal(isReplies([{ comment_id: 1, body: 'x'.repeat(10_001) }]), false);
        assert.equal(isReplies([{ comment_id: 1 }]), false);
    });
});

describe('mentionsAgent', () => {
    it('matches @claude, @cursor, @cursoragent, and @build in any case', () => {
        for (const body of ['Ask @Claude.', '@cursor review', '@CursorAgent fix', '@build review']) {
            assert.equal(mentionsAgent(body), true, body);
        }
    });

    it('does not match other text', () => {
        assert.equal(mentionsAgent('Fixed in the build step.'), false);
        assert.equal(mentionsAgent('Cursor found it.'), false);
    });
});

describe('cursorFixReplies', () => {
    /** @type {string} */
    let directory;
    let files = 0;

    before(async () => {
        directory = await mkdtemp(join(tmpdir(), 'cursor-fix-replies-'));
    });

    after(async () => {
        await rm(directory, { recursive: true, force: true });
    });

    /**
     * @param {string | undefined} content The replies file; `undefined` for no file.
     * @param {Record<string, any>} [routes]
     * @param {string} [ids]
     */
    async function reply(content, routes = {}, ids = '11 21') {
        files += 1;
        const file = join(directory, `replies-${files}.json`);
        if (content !== undefined) {
            await writeFile(file, content);
        }
        const github = fakeGitHub({
            'POST /repos/o/r/pulls/7/comments/11/replies': {},
            'POST /repos/o/r/pulls/7/comments/21/replies': {},
            'POST /repos/o/r/issues/7/comments': {},
            'POST /repos/o/r/issues/7/labels': {},
            ...routes,
        });
        const io = fakeIo({ token: 'job', repository: 'o/r', pr: '7', ids, file });
        /** @type {Error | null} */
        let error = null;
        try {
            await cursorFixReplies(io, { client: () => github });
        } catch (caught) {
            error = /** @type {Error} */ (caught);
        }
        return {
            io,
            error,
            posts: github.calls.filter(call => call.method === 'POST').map(call => [call.path, call.payload]),
        };
    }

    /** @param {string[]} ids */
    const report = ids => [
        '/repos/o/r/issues/7/comments',
        {
            body: `**NEEDS HUMAN**: Claude left no reply on these Cursor findings:\n\n${ids
                .map(id => `- https://github.com/o/r/pull/7#discussion_r${id}\n`)
                .join('')}\n\n${posted}`,
        },
    ];
    const label = ['/repos/o/r/issues/7/labels', { labels: ['help wanted'] }];

    it('posts a reply on each saved finding', async () => {
        const { io, error, posts } = await reply(
            JSON.stringify([
                { comment_id: 11, body: `Fixed in \`${'a'.repeat(40)}\`.\n\n` },
                { comment_id: 21, body: 'Already fixed.' },
            ]),
        );

        assert.equal(error, null);
        assert.deepEqual(io.outputs, { accounted: 'true' });
        assert.deepEqual(posts, [
            ['/repos/o/r/pulls/7/comments/11/replies', { body: `Fixed in \`${'a'.repeat(40)}\`.${signed}` }],
            ['/repos/o/r/pulls/7/comments/21/replies', { body: `Already fixed.${signed}` }],
        ]);
    });

    it('skips a reply to another comment or with a mention, reports its finding, and labels NEEDS HUMAN', async () => {
        const { io, posts } = await reply(
            JSON.stringify([
                { comment_id: 99, body: 'Other.' },
                { comment_id: 21, body: 'Ask @Claude.' },
                { comment_id: 11, body: '**NEEDS HUMAN**: the finding is wrong.' },
            ]),
        );

        assert.deepEqual(io.lines, [
            '::warning::Skipped a reply to comment 99: it is not a saved Cursor finding.',
            '::warning::Skipped the reply to comment 21: it mentions an agent.',
        ]);
        assert.deepEqual(posts, [
            ['/repos/o/r/pulls/7/comments/11/replies', { body: `**NEEDS HUMAN**: the finding is wrong.${signed}` }],
            report(['21']),
            label,
            label,
        ]);
    });

    it('reports every finding when Claude wrote no replies', async () => {
        const { io, error, posts } = await reply(undefined);

        assert.equal(error, null);
        assert.deepEqual(io.lines, ['Claude wrote no replies.']);
        assert.deepEqual(io.outputs, { accounted: 'true' });
        assert.deepEqual(posts, [report(['11', '21']), label]);
    });

    it('reads a path that is not a regular file as no replies, as test -f did', async () => {
        const path = join(directory, 'replies-directory.json');
        await mkdir(path);
        const github = fakeGitHub({
            'POST /repos/o/r/issues/7/comments': {},
            'POST /repos/o/r/issues/7/labels': {},
        });
        const io = fakeIo({ token: 'job', repository: 'o/r', pr: '7', ids: '11', file: path });

        await cursorFixReplies(io, { client: () => github });

        assert.deepEqual(io.lines, ['Claude wrote no replies.']);
        assert.deepEqual(io.outputs, { accounted: 'true' });
    });

    it(
        'reports every finding and fails on a regular file that cannot be read',
        { skip: process.getuid?.() === 0 ? 'root reads a file without the read permission' : false },
        async () => {
            const path = join(directory, 'replies-unreadable.json');
            await writeFile(path, '[]');
            await chmod(path, 0o000);
            const github = fakeGitHub({
                'POST /repos/o/r/issues/7/comments': {},
                'POST /repos/o/r/issues/7/labels': {},
            });
            const io = fakeIo({ token: 'job', repository: 'o/r', pr: '7', ids: '11 21', file: path });

            await assert.rejects(cursorFixReplies(io, { client: () => github }), {
                message: `${path} is not an array of {comment_id, body} replies.`,
            });
            assert.deepEqual(io.lines, []);
            assert.deepEqual(io.outputs, { accounted: 'true' });
            assert.deepEqual(
                github.calls.filter(call => call.method === 'POST').map(call => [call.path, call.payload]),
                [report(['11', '21']), label],
            );
        },
    );

    it('accounts for no findings without a report', async () => {
        const { io, posts } = await reply(undefined, {}, '');

        assert.deepEqual(io.outputs, { accounted: 'true' });
        assert.deepEqual(posts, []);
    });

    it('reports every finding and fails on a file that is not replies', async () => {
        for (const content of ['not JSON', '{"comment_id": 11}']) {
            const { io, error, posts } = await reply(content);

            assert.match(
                error?.message ?? '',
                /replies-[0-9]+\.json is not an array of \{comment_id, body\} replies\.$/u,
            );
            assert.deepEqual(io.outputs, { accounted: 'true' });
            assert.deepEqual(posts, [report(['11', '21']), label]);
        }
    });

    it('reports a reply that it could not post, and fails', async () => {
        const { io, error, posts } = await reply(
            JSON.stringify([
                { comment_id: 11, body: 'Fixed.' },
                { comment_id: 21, body: '**NEEDS HUMAN**' },
            ]),
            { 'POST /repos/o/r/pulls/7/comments/11/replies': () => httpError(502) },
        );

        assert.equal(error?.message, 'Some replies could not be posted. The report lists their findings.');
        assert.equal(io.lines[0], '::warning::Could not post the reply to comment 11.');
        assert.deepEqual(io.outputs, { accounted: 'true' });
        assert.deepEqual(posts.slice(2), [report(['11']), label]);
    });

    it('does not account for the findings when the report fails', async () => {
        const { io, error } = await reply(undefined, { 'POST /repos/o/r/issues/7/comments': () => httpError(502) });

        assert.equal(error?.message, 'GET /fake failed with HTTP 502: Error');
        assert.deepEqual(io.outputs, {});
    });
});

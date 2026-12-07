// Cursor Fix: post the replies that Claude wrote, only on the threads of the saved findings.
// The IDs come from the output of the findings step: Claude can rewrite the findings file.
// A reply with **NEEDS HUMAN** adds the `help wanted` label.
// Every saved finding without an accepted reply goes into a report, so it does not stay open unnoticed:
// the round marker stops another fix run for this head.
// `accounted` is `true` when every saved finding has a reply or is in a posted report: the round can be recorded.
// When the report fails to post, the step fails first, and the head stays open for a retry.
import { readFile, stat } from 'node:fs/promises';

import { helpWanted, needsHuman, signature } from '../lib/cursor.js';
import { parseJson } from '../lib/json.js';

/**
 * Whether the file is an array of `{ comment_id, body }` replies.
 * @param {unknown} replies
 * @returns {replies is { comment_id: number, body: string }[]}
 */
export function isReplies(replies) {
    return (
        Array.isArray(replies)
        && replies.every(
            reply =>
                typeof reply?.comment_id === 'number'
                && typeof reply.body === 'string'
                && [...reply.body].length > 0
                && [...reply.body].length <= 10_000,
        )
    );
}

/**
 * The text mentions an agent. A mention starts another agent.
 * `@cursor` also matches `@cursoragent`. Grok Build (formerly Cursor) answers `@build` on GitHub from 2026-12-07.
 * @param {string} body
 * @returns {boolean}
 */
export function mentionsAgent(body) {
    return /@(?:claude|cursor|build)/iu.test(body);
}

/**
 * Whether the path is a regular file, after a link, as `test -f` checks.
 * @param {string} path
 * @returns {Promise<boolean>}
 */
async function isRegularFile(path) {
    try {
        return (await stat(path)).isFile();
    } catch {
        return false;
    }
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function cursorFixReplies(io, { client }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const pr = io.required('pr');
    const file = io.required('file');
    const ids = io
        .input('ids')
        .split(/\s+/u)
        .filter(id => id !== '');
    /** @type {Set<string>} */
    const posted = new Set();

    const report = async () => {
        const missing = ids.filter(id => !posted.has(id));
        if (missing.length > 0) {
            const links = missing
                .map(id => `- https://github.com/${repository}/pull/${pr}#discussion_r${id}\n`)
                .join('');
            await needsHuman(
                github,
                repository,
                pr,
                `**NEEDS HUMAN**: Claude left no reply on these Cursor findings:\n\n${links}\n\n${signature}`,
            );
        }
        io.output('accounted', 'true');
    };

    // Only a missing file, or a path that is not a regular file, means no replies, as `[ ! -f ]` did.
    // A regular file that cannot be read fails the step after the report, as the failed `jq` did.
    if (!(await isRegularFile(file))) {
        io.info('Claude wrote no replies.');
        return report();
    }
    /** @type {unknown} */
    let replies;
    try {
        replies = parseJson(await readFile(file, 'utf8'));
    } catch {
        replies = null;
    }
    if (!isReplies(replies)) {
        await report();
        throw new Error(`${file} is not an array of {comment_id, body} replies.`);
    }

    let human = false;
    let failed = false;
    for (const reply of replies) {
        const id = String(reply.comment_id);
        if (!ids.includes(id)) {
            io.warning(`Skipped a reply to comment ${id}: it is not a saved Cursor finding.`);
            continue;
        }
        if (mentionsAgent(reply.body)) {
            io.warning(`Skipped the reply to comment ${id}: it mentions an agent.`);
            continue;
        }
        if (reply.body.includes('NEEDS HUMAN')) {
            human = true;
        }
        // A failed post must not skip the report below: the round marker still runs after this step.
        try {
            await github.post(`/repos/${repository}/pulls/${pr}/comments/${id}/replies`, {
                body: `${reply.body.replace(/\n+$/u, '')}\n\n*Written by Claude (Cursor Fix workflow)*`,
            });
        } catch {
            io.warning(`Could not post the reply to comment ${id}.`);
            failed = true;
            continue;
        }
        posted.add(id);
    }
    await report();
    if (failed) {
        throw new Error('Some replies could not be posted. The report lists their findings.');
    }
    if (human) {
        await helpWanted(github, repository, pr);
    }
}

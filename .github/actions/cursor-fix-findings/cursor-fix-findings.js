// Cursor Fix: save the open Cursor findings on the reviewed commit for Claude.
// Claude has no `gh api` rule: it reads the findings from this file,
// and it writes its replies to a file that a later step posts.
// The same query and rules as in `route`: all the comments of each thread, or the step fails.
import { writeFile } from 'node:fs/promises';

import { cursorThreads, isTrusted, waits, who } from '../lib/cursor.js';

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function cursorFixFindings(io, { client }) {
    const threads = await cursorThreads(client(io.required('token')), {
        repository: io.required('repository'),
        pr: Number(io.required('pr')),
        sha: io.required('sha'),
    });
    const findings = threads
        .filter(thread => !waits(thread))
        .map(thread => ({
            comment_id: thread.comments.nodes[0].databaseId,
            path: thread.path,
            line: thread.line,
            finding: thread.comments.nodes[0].body,
            replies: thread.comments.nodes
                .slice(1)
                .map(comment => ({ author: who(comment), trusted: isTrusted(comment), body: comment.body })),
        }));
    await writeFile(io.required('file'), `${JSON.stringify(findings, null, 2)}\n`);
    io.info(`Saved ${findings.length} findings.`);
    // Claude can change the file, but not this output: the later steps trust only these IDs.
    io.output('ids', findings.map(finding => finding.comment_id).join(' '));
}

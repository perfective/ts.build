// Cursor Fix, round 3 and later: no more fixes. Report the remaining findings, and the maintainer decides.
import { needsHuman, signature, workflowComments } from '../lib/cursor.js';

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function cursorFixReport(io, { client }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const pr = io.required('pr');
    const sha = io.required('sha');
    // Another job can push while this job waits for the lock. Then a new Cursor review follows.
    const current = (await github.get(`/repos/${repository}/pulls/${pr}`)).head.sha;
    if (current !== sha) {
        io.info(`The branch moved past the reviewed commit to ${current}. A new review follows.`);
        return;
    }
    // Another route run for the same head can queue a second report before this one posts its marker.
    const report = `<!-- cursor-fix-report: ${sha} -->`;
    if ((await workflowComments(github, repository, pr)).some(comment => comment.body.includes(report))) {
        io.info(`A report for ${sha} already ran.`);
        return;
    }
    await needsHuman(
        github,
        repository,
        pr,
        `Cursor findings remain on \`${sha}\` after two fix rounds.\n**NEEDS HUMAN**: examine the open Cursor threads.\n\n${signature}\n\n${report}`,
    );
}

// Cursor Fix: confirm that the reviewed commit is still the branch tip.
// Another run can push while this job waits in the `claude-<number>` queue.
// Another route run for the same head (for example, after a second Cursor result) can queue a fix job
// before this round posts its marker.
// The marker check of `route` runs before the lock, so check the markers again here.
import { ranFor, workflowComments } from '../lib/cursor.js';

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 * @param {import('../lib/exec.js').Exec} dependencies.exec
 * @param {string} dependencies.cwd The checkout.
 */
export async function cursorFixHead(io, { client, exec, cwd }) {
    const sha = io.required('sha');
    const head = await exec('git', ['rev-parse', 'HEAD'], { cwd });
    if (head.code !== 0) {
        throw new Error(`git rev-parse exited ${head.code}: ${head.stderr.trim()}`);
    }
    let current = true;
    if (head.stdout.trim() !== sha) {
        io.info('The branch moved past the reviewed commit. A new review follows.');
        current = false;
    } else if (
        ranFor(await workflowComments(client(io.required('token')), io.required('repository'), io.required('pr')), sha)
    ) {
        io.info(`A fix round or a report for ${sha} already ran.`);
        current = false;
    }
    io.output('current', String(current));
}

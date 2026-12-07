// Confirm that the head of the event is still the tip of the PR branch.
// A run that waited in a queue reviews only the head of its event: a newer push starts its own run.
// Any API error fails the step, so a later step never runs on a head that this action did not check.

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function branchTip(io, { client }) {
    const repository = io.required('repository');
    const number = io.required('number');
    const sha = io.required('sha');
    const tip = (await client(io.required('token')).get(`/repos/${repository}/pulls/${number}`)).head.sha;
    if (tip === sha) {
        io.output('current', 'true');
        return;
    }
    io.notice(`The branch moved from ${sha} to ${tip}, so this run does not review it.`);
    io.output('current', 'false');
}

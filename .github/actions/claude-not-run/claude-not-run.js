// The Claude action reports success even when Claude did not run, for example when the workflow files
// of a PR's test merge differ from the default branch (the Claude GitHub App refuses to run then).
// This comments on the issue or PR, can add a label, and fails the job, so a skipped run is not a green check.

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function claudeNotRun(io, { client }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const number = io.required('number');
    const label = io.input('label');
    await github.post(`/repos/${repository}/issues/${number}/comments`, { body: `${io.required('body')}\n` });
    if (label !== '') {
        await github.post(`/repos/${repository}/issues/${number}/labels`, { labels: [label] });
    }
    throw new Error('Claude did not run. See the workflow log of the Claude step.');
}

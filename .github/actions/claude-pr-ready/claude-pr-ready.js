// Claude: issue PRs are ready for review. Whatever `gh pr create` made, this marks the PR ready,
// including when the Claude step did not succeed. Only PRs that Claude opened for an issue,
// from a branch in this repository: the PR of the event, or the open PR of the issue.
import { openIssuePr } from '../lib/claude.js';

export const readyMutation = `
mutation($id: ID!) {
    markPullRequestReadyForReview(input: { pullRequestId: $id }) { pullRequest { isDraft } }
}`;

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function claudePrReady(io, { client }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const number = io.required('number');
    /** @type {number | null} */
    let pr = null;
    if (io.input('is-pr') === 'true') {
        const pull = await github.get(`/repos/${repository}/pulls/${number}`);
        // Any `feature/issue-` branch: unlike the issue lookup, this needs no `-` after the number.
        if (
            pull.state === 'open'
            && pull.user?.login === 'claude[bot]'
            && pull.head.repo?.full_name === repository
            && pull.head.ref.startsWith('feature/issue-')
        ) {
            pr = pull.number;
        }
    } else {
        pr = await openIssuePr(github, repository, number);
    }
    if (pr === null) {
        io.info('No PR that Claude opened for an issue.');
        return;
    }
    const pull = await github.get(`/repos/${repository}/pulls/${pr}`);
    if (pull.draft === true) {
        await github.graphql(readyMutation, { id: pull.node_id });
        io.info(`Marked PR #${pr} ready for review.`);
    }
}

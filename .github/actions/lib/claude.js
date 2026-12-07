// The PRs that Claude opened for issues: `feature/issue-<number>-...` branches in this repository, by `claude[bot]`.

/** The branch pattern that `publish-pr.yaml` accepts. */
export const publishBranch = /^publish-v[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/u;

/**
 * The issue of a PR that Claude opened for an issue, or null.
 * It is the digits of the branch name as they are, for example `007`, as the shell read them:
 * the concurrency lock and the issue lookup use the same text as Cursor Fix.
 * @param {any} pull A PR of the REST API.
 * @param {string} repository
 * @returns {string | null}
 */
export function claudeIssue(pull, repository) {
    if (pull.user?.login !== 'claude[bot]' || pull.head.repo?.full_name !== repository) {
        return null;
    }
    const match = /^feature\/issue-(?<issue>[0-9]+)-/u.exec(pull.head.ref);
    return match === null ? null : match.groups.issue;
}

/**
 * The newest open PR that Claude opened for the issue, or null.
 * @param {import('./github.js').GitHub} github
 * @param {string} repository
 * @param {number | string} issue
 * @returns {Promise<number | null>}
 */
export async function openIssuePr(github, repository, issue) {
    const pulls = await github.paginate(`/repos/${repository}/pulls?state=open&per_page=100`);
    // The literal prefix `feature/issue-<issue>-`, as the shell matched it: issue 7 does not take `feature/issue-007-x`.
    const numbers = pulls.filter(pull => claudeIssue(pull, repository) === String(issue)).map(pull => pull.number);
    return numbers.length === 0 ? null : Math.max(...numbers);
}

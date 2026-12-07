// Claude: in the lock, find the open PR that Claude opened for the issue.
// A run that waited behind another run on the same issue sees the PR that run opened.
// On an issue, the action checks out `main` and starts a new branch:
// it cannot work on the branch of a PR that Claude already opened for the issue.
// Then Claude does not commit, and asks for the request on the PR instead.
import { openIssuePr } from '../lib/claude.js';

/**
 * @param {number | string} issue
 * @param {number} pr
 * @returns {string}
 */
export function note(issue, pr) {
    return (
        `Issue #${issue} already has an open PR, #${pr}, and this run is on the issue, so it cannot work on that PR branch. `
        + 'Do not commit or push. Answer on the issue, and ask the maintainer to repeat the request '
        + `as an @claude comment on PR #${pr}, where the workflow checks out its branch.`
    );
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function claudeIssuePr(io, { client }) {
    const repository = io.required('repository');
    const issue = io.required('number');
    const pr = await openIssuePr(client(io.required('token')), repository, issue);
    if (pr === null) {
        return;
    }
    io.info(`Issue #${issue} already has the open PR #${pr}.`);
    // Single quotes: the note has no single quotes.
    io.output(
        'claude-args',
        `--disallowedTools mcp__github_file_ops__commit_files mcp__github_file_ops__delete_files --append-system-prompt '${note(issue, pr)}'`,
    );
}

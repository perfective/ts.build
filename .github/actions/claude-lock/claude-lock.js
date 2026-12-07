// Claude: find the work to lock, before the lock.
// The lock is the issue number for an issue, or for a PR that Claude opened for an issue
// (its branch is `feature/issue-<number>-...`); the PR number for any other PR.
// It reads only what a run in the lock cannot change: the event, and the author and the branch of the PR.
import { claudeIssue, publishBranch } from '../lib/claude.js';

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function claudeLock(io, { client }) {
    const repository = io.required('repository');
    const number = io.required('number');
    let lock = number;
    let claudePr = '';
    let fork = false;
    let publish = false;
    if (io.input('is-pr') === 'true') {
        const pull = await client(io.required('token')).get(`/repos/${repository}/pulls/${number}`);
        // A deleted fork has no `head.repo`, and it counts as a fork.
        fork = pull.head.repo?.full_name !== repository;
        if (fork) {
            io.notice(`PR #${number} is from a fork, so Claude does not run on it.`);
        } else if (publishBranch.test(pull.head.ref)) {
            publish = true;
            io.notice(`PR #${number} is a Publish PR, so the Publish PR workflow handles it.`);
        }
        const issue = claudeIssue(pull, repository);
        if (issue !== null) {
            lock = issue;
            claudePr = number;
        }
    }
    io.output('lock', lock);
    io.output('claude-pr', claudePr);
    io.output('fork', String(fork));
    io.output('publish', String(publish));
}

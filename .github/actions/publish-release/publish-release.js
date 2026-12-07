// Publish PR: check the sender, and find the version and the release issue, before the release lock.
// The `claude` label on a release issue approves the release.
// A maintainer's `@claude` request on a Publish PR (a `publish-vX.Y.Z` branch in this repository) asks for a fix-up.
import { hasWriteAccess, versionPattern } from '../lib/publish.js';

/** The newest open issues that the release issue lookup reads. */
export const issueWindow = 200;

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function publishRelease(io, { client }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const event = io.required('event');
    // The title is not trimmed: a title with a space after the version is not a release title.
    const title = io.raw('title');
    const number = io.required('number');
    const sender = io.required('sender');
    const packageName = io.required('package-name');

    /** @type {any} */
    let pull = null;
    let version = '';
    if (event !== 'issues') {
        // A release PR that Claude opened for an issue (`feature/issue-<number>-...`)
        // can have the title `Publish vX.Y.Z` too: it is a Claude issue PR,
        // and the general `Claude` workflow handles the request.
        // Then this job ends without a version, and `publish-pr` does not run.
        pull = await github.get(`/repos/${repository}/pulls/${number}`);
        const match = /^publish-v(?<version>.+)$/u.exec(pull.head.repo?.full_name === repository ? pull.head.ref : '');
        if (match === null || !versionPattern.test(match.groups.version)) {
            io.notice(`PR #${number} is not a Publish PR (a publish-vX.Y.Z branch in ${repository}).`);
            return;
        }
        version = match.groups.version;
    }
    // The `claude` label approves the release, and a user with triage access can add labels.
    // A comment needs write access too: the `MEMBER` association includes
    // organization members with read access only, and the job queues behind the release lock.
    if (!(await hasWriteAccess(github, repository, sender))) {
        throw new Error(`${sender} has no write access, so the request does not start a run.`);
    }
    let issue = '';
    if (event === 'issues') {
        // Compare a prefix, so the package name is not part of a regex.
        const prefix = `Release ${packageName} v`;
        version = title.startsWith(prefix) ? title.slice(prefix.length) : '';
        if (!versionPattern.test(version)) {
            throw new Error(`The title must be "${prefix}X.Y.Z".`);
        }
        issue = number;
    } else {
        if (pull.state !== 'open') {
            throw new Error(`PR #${number} is not open.`);
        }
        // The open release issue for this version (empty when there is none):
        // the lowest number among the 200 newest open issues, without the pull requests.
        // As `gh issue list --limit 200` did, the reads stop when they have the 200 issues.
        /** @type {any[]} */
        const issues = [];
        for await (const page of github.iterate(
            `/repos/${repository}/issues?state=open&sort=created&direction=desc&per_page=100`,
        )) {
            issues.push(.../** @type {any[]} */ (page).filter(item => item.pull_request === undefined));
            if (issues.length >= issueWindow) {
                break;
            }
        }
        const numbers = issues
            .slice(0, issueWindow)
            .filter(item => item.title === `Release ${packageName} v${version}`)
            .map(item => item.number)
            .sort((a, b) => a - b);
        issue = numbers.length === 0 ? '' : String(numbers[0]);
    }
    io.output('version', version);
    io.output('branch', `publish-v${version}`);
    io.output('issue', issue);
}

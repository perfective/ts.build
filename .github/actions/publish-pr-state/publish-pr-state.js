// Publish PR: the first step after the lock. A run that waited in the queue checks the state again,
// because the run ahead of it can have created the branch or opened the PR,
// and the PR can have been merged and tagged meanwhile. The later steps use only these results.
import { backportBranch, hasWriteAccess, publishPrs, refExists } from '../lib/publish.js';

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function publishPrState(io, { client }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const event = io.required('event');
    const number = io.required('number');
    const sender = io.required('sender');
    const version = io.required('version');
    const branch = io.required('branch');
    const issue = io.input('issue');
    const packageName = io.required('package-name');

    // The sender can lose write access while the run waits, and still add labels with triage access.
    // Thus, the job checks the permission again under the lock, before checkout.
    if (!(await hasWriteAccess(github, repository, sender))) {
        throw new Error(`${sender} no longer has write access.`);
    }
    const backport = backportBranch(version);
    const supported = (/** @type {string} */ base) => base === 'main' || base === backport;

    let pr = '';
    if (event === 'issues') {
        // The maintainer can change the title or remove the label while the run waits.
        // A changed version needs its own approval and lock.
        const current = await github.get(`/repos/${repository}/issues/${issue}`);
        if (current.state !== 'open') {
            throw new Error(`The release issue #${issue} is not open.`);
        }
        if (current.title !== `Release ${packageName} v${version}`) {
            throw new Error(`The release issue #${issue} no longer names v${version}.`);
        }
        if (!current.labels.some(/** @param {{ name: string }} label */ label => label.name === 'claude')) {
            throw new Error(`The release issue #${issue} no longer has the claude label.`);
        }
        // The approval is the label that `prepare` checked: the last change of the `claude` label
        // must be its addition by the same sender.
        // After a removal, another user's label is a new approval, and its own run checks it.
        const timeline = await github.paginate(`/repos/${repository}/issues/${issue}/timeline?per_page=100`);
        const last = timeline
            .filter(item => (item.event === 'labeled' || item.event === 'unlabeled') && item.label?.name === 'claude')
            .at(-1);
        const change = last === undefined ? '' : `${last.event} ${last.actor?.login}`;
        if (change !== `labeled ${sender}`) {
            throw new Error(
                `The last claude label change on #${issue} is not its addition by ${sender}: ${change || 'no label event'}.`,
            );
        }
    } else {
        // A follow-up writes only to the PR where the maintainer made the request.
        // `prepare` checked that its head is the Publish branch in this repository.
        const current = await github.get(`/repos/${repository}/pulls/${number}`);
        if (current.state !== 'open') {
            throw new Error(`PR #${number} is not open.`);
        }
        if (current.head.repo?.full_name !== repository || current.head.ref !== branch) {
            throw new Error(`PR #${number} is not from the ${branch} branch in ${repository}.`);
        }
        if (!supported(current.base.ref)) {
            throw new Error(`PR #${number} goes into ${current.base.ref}, not into main or ${backport}.`);
        }
        pr = number;
    }
    if (await refExists(github, repository, `tags/v${version}`)) {
        throw new Error(`The v${version} tag already exists.`);
    }
    // A merged Publish PR is done: the next step is the tag, not another commit.
    // This holds after the branch is deleted, too, and for a PR into any base.
    const merged = await publishPrs(github, repository, branch, 'merged');
    if (merged.length > 0) {
        throw new Error(`The Publish PR #${merged[0].number} from ${branch} is already merged.`);
    }
    let resume = false;
    if (await refExists(github, repository, `heads/${branch}`)) {
        resume = true;
        if (event === 'issues') {
            // The open Publish PR, into `main` or the backport branch
            // (none when Claude stopped before opening it, or it was closed).
            // With more than one, the label cannot select the PR, so the maintainer uses a follow-up.
            const open = await publishPrs(github, repository, branch, 'open');
            const other = open.find(item => !supported(item.base));
            if (other !== undefined) {
                throw new Error(
                    `PR #${other.number} from ${branch} goes into ${other.base}. `
                        + `A Publish PR goes into main or ${backport}. Close it, or change its base.`,
                );
            }
            if (open.length > 1) {
                throw new Error(
                    `More than one PR is open from ${branch}: ${open.map(item => `#${item.number}`).join(', ')}. `
                        + 'Post the @claude request on the intended Publish PR.',
                );
            }
            pr = open.length === 1 ? String(open[0].number) : '';
        }
    } else if (event !== 'issues') {
        throw new Error(`The ${branch} branch does not exist.`);
    }
    io.output('pr', pr);
    io.output('resume', String(resume));
    io.output('backport', backport);
}

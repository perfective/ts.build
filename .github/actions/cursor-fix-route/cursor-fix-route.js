// Cursor Fix: decide what to do with a finished Cursor review:
// `fix` (rounds 1 and 2), `report` (round 3 and later), or `none`.
import { marker } from '../cursor-review/cursor-review.js';
import { cursorThreads, maintainers, namedSha, ranFor, waits, workflowComments } from '../lib/cursor.js';

/** Cursor must be quiet on the PR for this long, in seconds, so the fix sees all the findings. */
export const quiet = 180;
/** The idle samples, 30 seconds apart: up to 20 minutes. */
export const samples = 41;
/** The reads of the Dependency Review runs, 30 seconds apart: up to 30 minutes. */
export const reviewReads = 60;
/** The delay between two samples or reads, in milliseconds. */
export const interval = 30_000;

/**
 * Seconds since the epoch.
 * @param {string} date
 * @returns {number}
 */
function seconds(date) {
    return Math.floor(Date.parse(date) / 1000);
}

/**
 * The seconds of the last Cursor comment, edit, review, or review comment on the PR, or 0.
 * A failed read throws: it is not the same as no activity.
 * @param {import('../lib/github.js').GitHub} github
 * @param {string} repository
 * @param {number} pr
 * @returns {Promise<number>}
 */
async function lastCursorActivity(github, repository, pr) {
    /** @type {(item: { user: { login: string } | null }) => boolean} */
    const cursor = item => item.user?.login === 'cursor[bot]';
    const issue = (await github.paginate(`/repos/${repository}/issues/${pr}/comments?per_page=100`))
        .filter(cursor)
        .map(item => item.updated_at);
    const reviews = (await github.paginate(`/repos/${repository}/pulls/${pr}/reviews?per_page=100`))
        .filter(cursor)
        .map(item => item.submitted_at)
        .filter(date => typeof date === 'string');
    const inline = (await github.paginate(`/repos/${repository}/pulls/${pr}/comments?per_page=100`))
        .filter(cursor)
        .map(item => item.updated_at);
    return Math.max(0, ...[...issue, ...reviews, ...inline].map(seconds));
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 * @param {(milliseconds: number) => Promise<void>} dependencies.sleep
 * @param {() => number} dependencies.now Milliseconds since the epoch.
 */
export async function cursorFixRoute(io, { client, sleep, now }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const pr = Number(io.required('pr'));
    /** @param {string} message */
    const none = message => {
        io.info(message);
        io.output('action', 'none');
    };

    const pull = await github.get(`/repos/${repository}/pulls/${pr}`);
    const branch = pull.head.ref;
    const sha = pull.head.sha;
    if (pull.state !== 'open') {
        return none(`PR #${pr} is not open.`);
    }
    if (pull.head.repo?.full_name !== repository) {
        return none(`PR #${pr} is not from a branch in this repository.`);
    }

    // Only the PRs that bots write: Renovate PRs and the PRs that Claude opened for an issue.
    let kind;
    let issue = '';
    let lock;
    const issueBranch = /^feature\/issue-([0-9]+)-/u.exec(branch);
    if (pull.user?.login === 'renovate[bot]' && branch.startsWith('renovate/')) {
        kind = 'dependency';
        lock = String(pr);
    } else if (pull.user?.login === 'claude[bot]' && issueBranch !== null) {
        kind = 'issue';
        issue = issueBranch[1];
        lock = issue;
    } else {
        return none(`PR #${pr} is not a Renovate PR or a Claude issue PR.`);
    }

    // A result that names a SHA is for that commit, and it must be the head.
    // A result without a SHA can be for any head: the findings are matched on the review commit below.
    // The text is the body in the event, not the current body:
    // another user can edit the comment while this run waits in the queue.
    const named = namedSha(io.input('comment-body'));
    if (named !== '' && !sha.startsWith(named)) {
        return none(`The Cursor result is for ${named}, but the head is ${sha}.`);
    }

    // A result for the head comes after the Cursor Review request for the head.
    // `sha` is the head when this run starts, not when the event came:
    // a run that waited in the route queue can start after a push.
    // A result for an older head can also come after the next request, and it can have no SHA:
    // on #107, Cursor edited the acknowledgement for `25a60b0` after the request for `0f6d0b9`.
    // Cursor creates the acknowledgement about 6 seconds after its request, and an edit does not change `created_at`.
    // Thus, a result that was created before the first request for the head is for an older head.
    // Only a request from a human maintainer counts:
    // Cursor Review posts it with the maintainer's token, and another author's marker does not count.
    // Without a request for the head, Cursor did not review it on this request, and the run does nothing.
    const requests = (await github.paginate(`/repos/${repository}/issues/${pr}/comments?per_page=100`))
        .filter(
            comment =>
                comment.user?.type === 'User'
                && maintainers.includes(comment.author_association)
                && (comment.body ?? '').includes(marker(sha)),
        )
        .map(comment => seconds(comment.created_at));
    if (requests.length === 0) {
        return none(`No Cursor Review request for ${sha}. The Cursor result is for another head.`);
    }
    if (seconds(io.required('comment-created-at')) < Math.min(...requests)) {
        return none(`The Cursor result came before the request for ${sha}. It is for an older head.`);
    }

    // Cursor posts the review comments of one head over minutes (up to 3 minutes apart on #106),
    // and a summary comment can come before them (#106 and #115).
    // Thus, wait until Cursor has been quiet on the PR for 3 minutes, so the fix sees all the findings.
    // When Cursor is still active after 20 minutes, the job fails, so the maintainer sees the skip
    // and can rerun it: a review comment does not start this workflow, so it alone gives no retry.
    // Read the head after each sample. A push during the wait starts a new Cursor review,
    // and its result starts a new run: this run stops at once, also for a result without a SHA,
    // because the review of the new head can still be in progress.
    // The activity of that review does not keep this run waiting, and it does not make it fail.
    // The head is read after the idle time, so the decision uses a head that is not older than that time.
    // The last sample comes after the last sleep, so the decision uses a fresh idle time.
    let idle = 0;
    for (let attempt = 1; attempt <= samples; attempt++) {
        const last = await lastCursorActivity(github, repository, pr);
        idle = Math.floor(now() / 1000) - last;
        const current = await github.get(`/repos/${repository}/pulls/${pr}`);
        if (current.state !== 'open') {
            return none(`PR #${pr} is not open.`);
        }
        if (current.head.sha !== sha) {
            return none(`The head moved to ${current.head.sha} during the wait. Its Cursor result starts a new run.`);
        }
        if (idle >= quiet) {
            break;
        }
        if (attempt < samples) {
            await sleep(interval);
        }
    }
    if (idle < quiet) {
        throw new Error(
            `Cursor is still active on PR #${pr} after 20 minutes, and the head is still ${sha}.`
                + ' Rerun this job when Cursor is done, or check the open Cursor threads.',
        );
    }

    const markers = await workflowComments(github, repository, pr);
    if (ranFor(markers, sha)) {
        return none(`A fix round or a report for ${sha} already ran.`);
    }

    // On a Renovate PR, Dependency Review can still push to the branch. Wait for it to finish.
    // The review waits for the `claude-<number>` lock, and a Claude job can hold it for a long time.
    // When the review is still active after the wait, the fix or report job queues behind it
    // in the same lock. After it gets the lock, it checks that the reviewed commit is still the tip.
    if (kind === 'dependency') {
        let active = 0;
        for (let read = 1; read <= reviewReads; read++) {
            // In a called workflow, the run belongs to the caller. Each caller must be named `dependency-review.yaml`.
            const runs = await github.get(
                `/repos/${repository}/actions/workflows/dependency-review.yaml/runs?head_sha=${sha}`,
            );
            active = runs.workflow_runs.filter(
                (/** @type {{ status: string }} */ run) => run.status !== 'completed',
            ).length;
            if (active === 0) {
                break;
            }
            // As in the shell loop, the wait also follows the last read: the head is read after it.
            await sleep(interval);
        }
        if (active !== 0) {
            io.info(`Dependency Review is still active on ${sha}. The fix job waits for it in the lock.`);
        }
        const current = (await github.get(`/repos/${repository}/pulls/${pr}`)).head.sha;
        if (current !== sha) {
            return none(`Dependency Review pushed ${current}. A new review follows.`);
        }
    }

    // Open Cursor findings on the reviewed head, without the ones that wait for a maintainer.
    const open = (await cursorThreads(github, { repository, pr, sha })).filter(thread => !waits(thread)).length;
    if (open === 0) {
        return none(`No open Cursor findings on ${sha}.`);
    }

    const round = markers.filter(comment => comment.body.includes('<!-- cursor-fix-round: ')).length + 1;
    const action = round <= 2 ? 'fix' : 'report';
    io.info(`Round ${round} for ${sha}: ${open} open findings, action ${action}.`);
    io.output('action', action);
    io.output('pr', String(pr));
    io.output('branch', branch);
    io.output('sha', sha);
    io.output('kind', kind);
    io.output('issue', issue);
    io.output('lock', lock);
    io.output('round', String(round));
}

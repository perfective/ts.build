// Issue Queue: a parent issue with the `claude-queue` label runs its sub-issues one at a time, in their order.
// Only numbers, the repository, and the sender login are inputs.
// Issue titles are read only to find release issues. Issue bodies are never used.
import { GitHubError, splitRepository } from '../lib/github.js';

const signature = '*Posted by GitHub Actions (Issue Queue workflow)*';
const approvedPattern = /<!-- issue-queue-approved: (?<list>[0-9 ]+) -->/u;

export const issueQuery = `
query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
        issue(number: $number) {
            number
            state
            labels(first: 100) { nodes { name } }
            parent { number repository { nameWithOwner } }
            subIssues(first: 100) {
                nodes {
                    number
                    state
                    title
                    repository { nameWithOwner }
                    labels(first: 100) { nodes { name } }
                }
            }
        }
    }
}`;

/** The label events and the sub-issue changes of the parent, oldest first. */
export const timelineQuery = `
query($owner: String!, $name: String!, $number: Int!) {
    repository(owner: $owner, name: $name) {
        issue(number: $number) {
            timelineItems(last: 100, itemTypes: [LABELED_EVENT, SUB_ISSUE_ADDED_EVENT, SUB_ISSUE_REMOVED_EVENT]) {
                nodes {
                    __typename
                    ... on LabeledEvent { createdAt actor { login } label { name } }
                    ... on SubIssueAddedEvent { createdAt }
                    ... on SubIssueRemovedEvent { createdAt }
                }
            }
        }
    }
}`;

/**
 * GitHub Actions compares strings without case in `contains` and `startsWith`,
 * so the Claude and Publish PR workflows match labels and titles without case. The queue does the same.
 * @param {{ labels: { nodes: { name: string }[] } }} issue
 * @param {string} label In lower case.
 * @returns {boolean}
 */
export function hasLabel(issue, label) {
    return issue.labels.nodes.some(node => node.name.toLowerCase() === label);
}

/**
 * The state of a sub-issue in the queue.
 * @param {{ state: string, labels: { nodes: { name: string }[] } }} issue
 * @returns {'closed' | 'running' | 'open'}
 */
export function queueState(issue) {
    if (issue.state !== 'OPEN') {
        return 'closed';
    }
    return hasLabel(issue, 'claude') ? 'running' : 'open';
}

/**
 * The Claude workflow skips release issues, and Publish PR takes a `Release <package-name> v` title
 * with the `claude` label as the maintainer's approval of a release.
 * @param {{ title: string, labels: { nodes: { name: string }[] } }} issue
 * @param {string} packageName
 * @returns {boolean}
 */
export function isRelease(issue, packageName) {
    return hasLabel(issue, 'release') || issue.title.toLowerCase().startsWith(`release ${packageName} v`.toLowerCase());
}

/**
 * The approved list of an approval comment.
 * @param {string} body
 * @returns {string}
 */
export function approvedList(body) {
    return approvedPattern.exec(body)?.groups.list ?? '';
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function issueQueue(io, { client }) {
    const queueToken = io.input('queue-token');
    if (queueToken === '') {
        throw new Error('The issue-queue environment has no ISSUE_QUEUE_TOKEN secret.');
    }
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const { owner, name } = splitRepository(repository);
    const action = io.required('action');
    const number = Number(io.required('number'));
    const sender = io.required('sender');
    const packageName = io.required('package-name');

    // Only a user with write access can start or move a queue.
    // An issue author can close their own issue, and that must not start Claude.
    // A 404 means that the sender is not a user of this repository. Any other error fails the job,
    // so a queue does not stall behind a green run.
    /** @type {string} */
    let permission;
    try {
        permission = (await github.get(`/repos/${repository}/collaborators/${sender}/permission`)).permission;
    } catch (error) {
        if (!(error instanceof GitHubError && error.status === 404)) {
            throw new Error(`Could not read the permission of ${sender}: ${error.message}`, { cause: error });
        }
        permission = 'none';
    }
    if (!['admin', 'maintain', 'write'].includes(permission)) {
        io.info(`${sender} has no write access, so the queue does not move.`);
        return;
    }

    /** @type {(issue: number) => Promise<any>} */
    const issue = async issueNumber =>
        (await github.graphql(issueQuery, { owner, name, number: issueNumber })).repository.issue;

    // A parent or a sub-issue can be in another repository of the same owner,
    // and its number is not a number in this repository.
    /** @type {number} */
    let parent;
    if (action === 'labeled') {
        parent = number;
    } else {
        const closed = await issue(number);
        // GraphQL gives `issue: null` for an issue that was deleted or transferred after the event.
        if (closed === null) {
            io.info(`Issue #${number} is no longer in ${repository}.`);
            return;
        }
        if (closed.parent === null || closed.parent.repository.nameWithOwner !== repository) {
            io.info(`Issue #${number} has no parent issue in ${repository}.`);
            return;
        }
        parent = closed.parent.number;
    }
    const queue = await issue(parent);
    // A deleted or transferred parent (`null`) stops the queue the same way.
    if (queue === null || queue.state !== 'OPEN' || !hasLabel(queue, 'claude-queue')) {
        io.info(`Issue #${parent} is not an open issue with the claude-queue label.`);
        return;
    }

    // Read the comments first: a failed read fails the job, instead of a second notice.
    // Only the comments of this workflow (`github-actions[bot]`) count. Anyone can quote a marker.
    /** @type {{ id: number, body: string, created_at: string }[]} */
    const comments = (await github.paginate(`/repos/${repository}/issues/${parent}/comments?per_page=100`)).filter(
        comment => comment.user?.login === 'github-actions[bot]',
    );
    /** @type {(text: string, marker: string) => Promise<number>} */
    const comment = async (text, marker) => {
        const created = await github.post(`/repos/${repository}/issues/${parent}/comments`, {
            body: `${text}\n\n${signature}\n\n${marker}`,
        });
        return created.id;
    };
    // Post a notice once: skip it when a comment of this workflow already has the marker.
    /** @type {(text: string, marker: string) => Promise<void>} */
    const notice = async (text, marker) => {
        if (!comments.some(posted => posted.body.includes(marker))) {
            await comment(text, marker);
        }
    };

    /** @type {{ number: number, state: string, title: string, repository: { nameWithOwner: string }, labels: { nodes: { name: string }[] } }[]} */
    const subIssues = queue.subIssues.nodes;
    const current = subIssues.map(subIssue => subIssue.number).join(' ');
    // Check on every event, before the numbers are trusted: a sub-issue in another repository
    // can have the number of an approved sub-issue, and the label would go to the local issue.
    if (!subIssues.every(subIssue => subIssue.repository.nameWithOwner === repository)) {
        await notice(
            'Some sub-issues are in another repository, so the queue does not move.\n'
                + 'Remove them from the sub-issues, and then remove the claude-queue label and add it again.',
            `<!-- issue-queue-foreign: ${current} -->`,
        );
        io.info(`Issue #${parent} has sub-issues in another repository.`);
        return;
    }

    /** @type {number} */
    let approval;
    /** @type {string} */
    let approved;
    if (action === 'labeled') {
        if (current === '') {
            io.info(`Issue #${parent} has no sub-issues.`);
            return;
        }
        // The label event identifies the writer, but the job reads the sub-issues later.
        // The writer approves only the sub-issues that existed when the label was added:
        // stop when a sub-issue was added or removed at or after that time.
        /** @type {{ __typename: string, createdAt: string, actor?: { login: string } | null, label?: { name: string } }[]} */
        const events = (await github.graphql(timelineQuery, { owner, name, number: parent })).repository.issue
            .timelineItems.nodes;
        const labeledAt = events
            .filter(
                event =>
                    event.__typename === 'LabeledEvent'
                    && event.label?.name.toLowerCase() === 'claude-queue'
                    && event.actor?.login === sender,
            )
            .at(-1)?.createdAt;
        if (labeledAt === undefined) {
            throw new Error(`The timeline of #${parent} has no claude-queue label event by ${sender}.`);
        }
        if (events.some(event => event.__typename !== 'LabeledEvent' && event.createdAt >= labeledAt)) {
            await notice(
                'The sub-issues changed after the claude-queue label was added, so the queue does not start.\n'
                    + 'To approve the current list, remove the claude-queue label and add it again.',
                `<!-- issue-queue-unconfirmed: ${labeledAt} -->`,
            );
            io.info(`The sub-issues of #${parent} changed after the label event.`);
            return;
        }
        // A retry of the same label event reuses the approval that it already posted.
        const posted = comments.find(posted => posted.created_at >= labeledAt && approvedPattern.test(posted.body));
        if (posted === undefined) {
            const list = subIssues.map(subIssue => `#${subIssue.number}`).join(', ');
            approval = await comment(
                `${sender} started the queue: ${list}.`,
                `<!-- issue-queue-approved: ${current} -->`,
            );
            approved = current;
        } else {
            approval = posted.id;
            approved = approvedList(posted.body);
        }
    } else {
        const posted = comments.findLast(posted => approvedPattern.test(posted.body));
        if (posted === undefined) {
            io.info(`Issue #${parent} has no approved queue.`);
            return;
        }
        approval = posted.id;
        approved = approvedList(posted.body);
    }
    if (approved !== current) {
        await notice(
            'The sub-issues changed after the queue started, so the queue stops.\n'
                + 'To approve the new list, remove the claude-queue label and add it again.',
            `<!-- issue-queue-changed: ${approval} -->`,
        );
        io.info(`The sub-issues of #${parent} changed after the approval.`);
        return;
    }

    // The approved list equals the current list, so the sub-issues are in their approved order.
    const total = subIssues.length;
    // One sub-issue at a time: check the whole list for a running sub-issue first.
    // If the run that added its label did not post the start notice, post it now.
    const running = subIssues.findIndex(subIssue => queueState(subIssue) === 'running');
    if (running >= 0) {
        const n = subIssues[running].number;
        await notice(`Started #${n} (${running + 1} of ${total}).`, `<!-- issue-queue-started: ${n} -->`);
        io.info(`Sub-issue #${n} of #${parent} is still open with the claude label.`);
        return;
    }
    const next = subIssues.findIndex(subIssue => queueState(subIssue) === 'open');
    if (next >= 0) {
        const subIssue = subIssues[next];
        const n = subIssue.number;
        if (isRelease(subIssue, packageName)) {
            await notice(
                `#${n} is a release issue, so the queue does not start it.\n`
                    + 'Close it or remove it from the sub-issues, and then remove the claude-queue label and add it again.',
                `<!-- issue-queue-release: ${n} -->`,
            );
            io.info(`Sub-issue #${n} of #${parent} is a release issue.`);
            return;
        }
        // Labels that `GITHUB_TOKEN` adds do not start workflows. So the label is added
        // with the maintainer's fine-grained token, and the maintainer is the sender of the `labeled` event.
        await client(queueToken).post(`/repos/${repository}/issues/${n}/labels`, { labels: ['claude'] });
        await comment(`Started #${n} (${next + 1} of ${total}).`, `<!-- issue-queue-started: ${n} -->`);
        io.info(`Added the claude label to #${n} (${next + 1} of ${total} in #${parent}).`);
        return;
    }

    await notice(
        `All ${total} sub-issues are closed. The tasks that remain on this issue are for the maintainer.`,
        `<!-- issue-queue-done: ${approval} -->`,
    );
    io.info(`The queue of #${parent} is done.`);
}

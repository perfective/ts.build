// The rules that the Cursor Fix jobs share: the reviewed commit of a Cursor result, the Cursor findings,
// the trusted comments, and the markers of this workflow.

/** The trusted associations of a human maintainer. */
export const maintainers = ['OWNER', 'MEMBER', 'COLLABORATOR'];

/** The signature of a comment that this workflow posts. */
export const signature = '*Posted by GitHub Actions (Cursor Fix workflow)*';

/**
 * The commit that a Cursor result names in its first line, in lower case, or an empty string.
 * Cursor writes the SHA only sometimes, and in different forms. Only an explicit commit reference counts:
 * 1. "Reviewed <SHA>." or "Reviewed head <SHA>" at the start of the line, with or without backticks:
 *    the form that the review request asks for. It always wins.
 * 2. Otherwise, the first of these forms in the line:
 *    - the whole word "reviewed" before a SHA ("Based on `<A>`, reviewed <B>.");
 *    - "head" before a SHA in backticks ("Head `<SHA>` needs", "on the later head `<SHA>`");
 *    - "finding", "note", or "change" (or their plurals) and "on" before a SHA in backticks
 *      ("No findings on `<SHA>`.", "Two notes on `<SHA>`.");
 *    - "review of" before a SHA in backticks ("Security review of `<SHA>`");
 *    - a SHA in backticks at the start of the line ("`<SHA>` has one problem").
 *    In the last form only, a number of more than 8 digits is a GitHub ID, for example a run ID,
 *    and the next candidate counts: Cursor abbreviates a SHA to 7 or 8 characters.
 * These forms have every SHA in the first lines of the Cursor results on #54 to #115,
 * and every "Reviewed" there is at the start of the line.
 * A later SHA is another commit, for example
 * "Two notes on `<A>`. The inline comments are on the later head `<B>`." on #80,
 * or "Two findings on `<A>`. Previously reviewed <B>."
 * "Unreviewed" is not "reviewed", and other hex words in prose are not SHAs, for example
 * GitHub IDs in links (`#issuecomment-<id>` on #84 and #104, `/actions/runs/<id>` on #55).
 * A SHA can be only hex letters, or only digits.
 * The comment is untrusted text: only this SHA is read from it.
 * @param {string} body
 * @returns {string}
 */
export function namedSha(body) {
    const line = body.split('\n').find(text => /\S/u.test(text)) ?? '';
    const reviewed = /^[#*_\s]*Reviewed[*_\s]+(?:head[*_\s]+)?`?([0-9a-f]{7,40})(?![0-9a-z])/iu.exec(line);
    if (reviewed !== null) {
        return reviewed[1].toLowerCase();
    }
    const forms = new RegExp(
        [
            '\\breviewed[*_\\s]+(?:head[*_\\s]+)?`?(?<reviewed>[0-9a-f]{7,40})(?![0-9a-z])',
            '\\bhead[*_\\s]+`(?<head>[0-9a-f]{7,40})`',
            '\\b(?:findings?|notes?|changes?)[*_\\s]+on[*_\\s]+`(?<on>[0-9a-f]{7,40})`',
            '\\breview[*_\\s]+of[*_\\s]+`(?<of>[0-9a-f]{7,40})`',
            '^[#*_\\s]*`(?<start>[0-9a-f]{7,40})`',
        ].join('|'),
        'giu',
    );
    for (const match of line.matchAll(forms)) {
        const [name, sha] = /** @type {[string, string]} */ (
            Object.entries(/** @type {Record<string, string | undefined>} */ (match.groups)).find(
                ([, value]) => value !== undefined,
            )
        );
        if (name !== 'start' || !/^[0-9]{9,}$/u.test(sha)) {
            return sha.toLowerCase();
        }
    }
    return '';
}

/**
 * Whether a review comment is a Cursor summary, not a finding.
 * Cursor sometimes posts its summary as a review comment ("Reviewed <SHA>." and "No findings."
 * on #106 `e8174f4` and `d57aca8`).
 * A summary is a complete verdict line, without emphasis or code marks:
 * "No findings." or "No findings on <SHA>.", after an optional "Reviewed <SHA>." on that line or the line before.
 * A finding that only starts with "No findings" ("No findings are emitted when ...") stays.
 * A quoted verdict ("> No findings.") is output that a finding quotes, so it stays too.
 * The lines are counted before the marks are removed: a code fence stays a line,
 * so a fenced sample ("```", "No findings.", "```") is not the first verdict line.
 * A line indented by 4 spaces or a tab is an indented code block, never a verdict.
 * @param {string | null | undefined} body
 * @returns {boolean}
 */
export function isSummary(body) {
    const lines = (body ?? '')
        .split('\n')
        .filter(line => /\S/u.test(line))
        .map(line => (/^(?: {4}|\t)/u.test(line) ? '' : line.trim().replaceAll(/[*_`]/gu, '')));
    const reviewed = 'Reviewed\\s+(?:head\\s+)?[0-9a-fA-F]{7,40}\\.?';
    const verdict = 'No findings(?:\\s+on\\s+(?:head\\s+)?[0-9a-fA-F]{7,40})?\\.?';
    const [first = '', second = ''] = lines;
    return (
        new RegExp(`^(?:${reviewed}\\s*)?${verdict}$`, 'iu').test(first)
        || (new RegExp(`^${reviewed}$`, 'iu').test(first) && new RegExp(`^${verdict}$`, 'iu').test(second))
    );
}

/**
 * @typedef {object} ThreadComment
 * @property {number} databaseId
 * @property {{ __typename: string, login: string } | null} author
 * @property {string} [authorAssociation]
 * @property {string | null} body
 * @property {{ oid: string } | null} [originalCommit]
 */

/**
 * @typedef {object} Thread
 * @property {string} id
 * @property {boolean} isResolved
 * @property {string | null} path
 * @property {number | null} line
 * @property {{ pageInfo: { hasNextPage: boolean }, nodes: ThreadComment[] }} comments
 */

/**
 * The login of a comment author without `[bot]`: GraphQL gives the login of a bot without it.
 * @param {{ author: { login: string } | null }} comment
 * @returns {string}
 */
export function who(comment) {
    return (comment.author?.login ?? '').replace(/\[bot\]$/u, '');
}

/**
 * A trusted comment is a reply that this workflow posted for Claude (the `github-actions` bot)
 * or a comment from a human maintainer.
 * @param {ThreadComment} comment
 * @returns {boolean}
 */
export function isTrusted(comment) {
    return (
        (comment.author?.__typename === 'Bot' && comment.author.login === 'github-actions')
        || (comment.author?.__typename === 'User' && maintainers.includes(comment.authorAssociation ?? ''))
    );
}

/**
 * A thread waits for the maintainer when its newest trusted comment has NEEDS HUMAN.
 * The comments of other authors do not count:
 * their NEEDS HUMAN does not stop a fix, and their later comment does not reopen a waiting thread.
 * @param {Thread} thread
 * @returns {boolean}
 */
export function waits(thread) {
    const trusted = thread.comments.nodes.filter(isTrusted);
    return (trusted.at(-1)?.body ?? '').includes('NEEDS HUMAN');
}

const threadsQuery = `query($owner: String!, $name: String!, $pr: Int!) {
    repository(owner: $owner, name: $name) {
        pullRequest(number: $pr) {
            reviewThreads(first: 100) {
                nodes {
                    id
                    isResolved
                    path
                    line
                    comments(first: 100) {
                        pageInfo { hasNextPage }
                        nodes {
                            databaseId author { __typename login } authorAssociation body
                            originalCommit { oid }
                        }
                    }
                }
            }
        }
    }
}`;

const commentsQuery = `query($id: ID!, $endCursor: String) {
    node(id: $id) {
        ... on PullRequestReviewThread {
            comments(first: 100, after: $endCursor) {
                pageInfo { hasNextPage endCursor }
                nodes { databaseId author { __typename login } authorAssociation body }
            }
        }
    }
}`;

/**
 * The unresolved Cursor finding threads on the reviewed commit, with all their comments.
 * A finding is on the commit when the commit of its Cursor review (`originalCommit`,
 * the `commit_id` of the review) is that commit. GitHub sets that commit, so it is the reliable link.
 * A Cursor summary in a review comment is not a finding.
 * A thread of more than 100 comments gets the rest from more pages.
 * When a page fails, this throws, so a decision never uses a part of a thread.
 * @param {import('./github.js').GitHub} github
 * @param {{ repository: string, pr: number, sha: string }} pull
 * @returns {Promise<Thread[]>}
 */
export async function cursorThreads(github, { repository, pr, sha }) {
    const [owner, name] = repository.split('/');
    const data = await github.graphql(threadsQuery, { owner, name, pr });
    /** @type {Thread[]} */
    const threads = data.repository.pullRequest.reviewThreads.nodes.filter(
        (/** @type {Thread} */ thread) =>
            !thread.isResolved
            && who(thread.comments.nodes[0]) === 'cursor'
            && thread.comments.nodes[0].originalCommit?.oid === sha
            && !isSummary(thread.comments.nodes[0].body),
    );
    for (const thread of threads.filter(item => item.comments.pageInfo.hasNextPage)) {
        /** @type {ThreadComment[]} */
        const nodes = [];
        /** @type {string | null} */
        let endCursor = null;
        do {
            const page = (await github.graphql(commentsQuery, { id: thread.id, endCursor })).node.comments;
            nodes.push(...page.nodes);
            endCursor = page.pageInfo.hasNextPage ? page.pageInfo.endCursor : null;
        } while (endCursor !== null);
        thread.comments.nodes = nodes;
    }
    return threads;
}

/**
 * The comments of this workflow. Only this workflow posts the `cursor-fix-*` markers, as `github-actions[bot]`.
 * A marker in a comment from another author does not use the round budget or stop a fix.
 * Match the full login and the bot type: a user account can have the base name `github-actions`.
 * @param {import('./github.js').GitHub} github
 * @param {string} repository
 * @param {string | number} pr
 * @returns {Promise<{ body: string }[]>}
 */
export async function workflowComments(github, repository, pr) {
    const comments = await github.paginate(`/repos/${repository}/issues/${pr}/comments?per_page=100`);
    return comments
        .filter(comment => comment.user?.login === 'github-actions[bot]' && comment.user.type === 'Bot')
        .map(comment => ({ body: comment.body ?? '' }));
}

/**
 * Whether a fix round or a report for the commit already ran.
 * @param {{ body: string }[]} markers The comments of this workflow.
 * @param {string} sha
 * @returns {boolean}
 */
export function ranFor(markers, sha) {
    const pattern = new RegExp(`<!-- cursor-fix-(?:round: [0-9]+|report:) ${sha} -->`, 'u');
    return markers.some(comment => pattern.test(comment.body));
}

/**
 * Comments on the PR, and adds the `help wanted` label.
 * @param {import('./github.js').GitHub} github
 * @param {string} repository
 * @param {string | number} pr
 * @param {string} body
 */
export async function needsHuman(github, repository, pr, body) {
    await github.post(`/repos/${repository}/issues/${pr}/comments`, { body });
    await helpWanted(github, repository, pr);
}

/**
 * Adds the `help wanted` label.
 * @param {import('./github.js').GitHub} github
 * @param {string} repository
 * @param {string | number} pr
 */
export async function helpWanted(github, repository, pr) {
    await github.post(`/repos/${repository}/issues/${pr}/labels`, { labels: ['help wanted'] });
}

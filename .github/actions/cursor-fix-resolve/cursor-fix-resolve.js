// Cursor Fix: resolve the threads that Claude fixed.
// A thread is resolved only when it is a saved finding, and the last reply, which the replies step posted for Claude,
// names the full SHA of the verified commit of this run or of the reviewed commit, and does not ask for a decision.
import { who } from '../lib/cursor.js';

const threadsQuery = `query($owner: String!, $name: String!, $pr: Int!) {
    repository(owner: $owner, name: $name) {
        pullRequest(number: $pr) {
            reviewThreads(first: 100) {
                nodes {
                    id
                    isResolved
                    firstComment: comments(first: 1) { nodes { databaseId author { login } } }
                    lastComment: comments(last: 1) { nodes { author { __typename login } body } }
                }
            }
        }
    }
}`;

const resolveMutation = `mutation($thread: ID!) {
    resolveReviewThread(input: {threadId: $thread}) { thread { id } }
}`;

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function cursorFixResolve(io, { client }) {
    const sha = io.required('sha');
    const before = io.required('before');
    if (!/^[0-9a-f]{40}$/u.test(sha) || !/^[0-9a-f]{40}$/u.test(before)) {
        throw new Error('Unexpected commit SHA.');
    }
    const github = client(io.required('token'));
    const [owner, name] = io.required('repository').split('/');
    const saved = io
        .input('ids')
        .split(/\s+/u)
        .filter(id => id !== '')
        .map(Number);
    const data = await github.graphql(threadsQuery, { owner, name, pr: Number(io.required('pr')) });
    const threads = data.repository.pullRequest.reviewThreads.nodes.filter((/** @type {any} */ thread) => {
        const first = thread.firstComment.nodes[0];
        const last = thread.lastComment.nodes[0];
        const body = last.body ?? '';
        return (
            !thread.isResolved
            && saved.includes(first.databaseId)
            && who(first) === 'cursor'
            // The full login and the bot type: GraphQL gives the login of a bot without `[bot]`.
            && last.author?.__typename === 'Bot'
            && last.author.login === 'github-actions'
            && !body.includes('NEEDS HUMAN')
            && (body.includes(sha) || body.includes(before))
        );
    });
    for (const thread of threads) {
        await github.graphql(resolveMutation, { thread: thread.id });
    }
}

// Cursor Fix: record the round. The marker counts the round, and it stops a second fix run for the same head.
import { signature } from '../lib/cursor.js';

/**
 * @param {{ round: string, before: string, state: string, after: string, tip: string }} round
 * @returns {string}
 */
export function roundComment({ round, before, state, after, tip }) {
    let result;
    if (state === 'verified') {
        result = `Claude pushed \`${after}\`. Cursor reviews it next.`;
    } else if (state === 'none') {
        result = 'Claude did not push a commit. The open findings wait for the maintainer.';
    } else {
        result = `The branch tip \`${tip}\` is not a verified commit of this run. No threads were resolved.`;
    }
    return `Cursor fix round ${round} of 2 for \`${before}\`.\n${result}\n\n${signature}\n\n<!-- cursor-fix-round: ${round} ${before} -->`;
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function cursorFixRound(io, { client }) {
    const github = client(io.required('token'));
    const body = roundComment({
        round: io.required('round'),
        before: io.required('before'),
        state: io.input('state'),
        after: io.input('after'),
        tip: io.input('tip'),
    });
    await github.post(`/repos/${io.required('repository')}/issues/${io.required('pr')}/comments`, { body });
}

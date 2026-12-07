// Cursor Fix: check whether Claude committed, and count only the commit that this run made.
// The Claude action writes each SDK message, the tool results too, to its execution file in `RUNNER_TEMP`
// after Claude ends, and Claude edits only in the checkout.
// Thus, the SHA in the result of a commit tool comes from the tool, not from the text of Claude.
// The commit counts only when it is the one commit of the run, the branch tip,
// a direct child of the reviewed commit, verified by GitHub, and authored by the Claude GitHub App.
// `state` is `none` (no commit, and the tip is the reviewed commit), `verified`, or `unverified`.
// `sha` is the verified commit, or the reviewed commit otherwise.
// The workflow resolves no thread when it cannot tie the branch tip to this run:
// then this action reports it on the PR and fails, and the later steps still run.
import { readFile } from 'node:fs/promises';

import { needsHuman, signature } from '../lib/cursor.js';
import { parseJson } from '../lib/json.js';

const commitTools = ['mcp__github_file_ops__commit_files', 'mcp__github_file_ops__delete_files'];

/**
 * @param {unknown} value
 * @returns {any[]}
 */
function contentOf(value) {
    const content = /** @type {{ message?: { content?: unknown } }} */ (value)?.message?.content;
    return Array.isArray(content) ? content.filter(item => typeof item === 'object' && item !== null) : [];
}

/**
 * `.type` of jq: null for null, the field of an object, and an error for any other value.
 * @param {unknown} value
 * @returns {unknown}
 */
function typeOf(value) {
    if (value === null) {
        return null;
    }
    if (typeof value !== 'object' || Array.isArray(value)) {
        throw new TypeError(`Cannot index ${Array.isArray(value) ? 'array' : typeof value} with "type".`);
    }
    return /** @type {{ type?: unknown }} */ (value).type;
}

/**
 * The text of a tool result, as the jq filter of the shell read it:
 * a string, or the joined `text` of the `text` parts, with null parts skipped.
 * `map` of jq iterates an array or the values of an object, and fails on any other value.
 * @param {unknown} content
 * @returns {string}
 */
function resultText(content) {
    if (typeof content === 'string') {
        return content;
    }
    if (content === null || typeof content !== 'object') {
        throw new TypeError('A commit tool result has no readable content.');
    }
    return Object.values(content)
        .filter(part => typeOf(part) === 'text')
        .map(part => part.text)
        .join('');
}

/**
 * The SHAs of the commits that the commit tools of this run made, sorted and unique.
 * Only a successful `tool_result` of a `tool_use` of a commit tool counts. A SHA in a text of Claude does not count.
 * @param {unknown[]} messages The execution file.
 * @returns {string[]}
 * @throws {TypeError} When a result of a commit tool cannot be read, as the jq filter of the shell failed.
 */
export function recordedCommits(messages) {
    const uses = new Set(
        messages
            .filter(message => /** @type {{ type?: string }} */ (message)?.type === 'assistant')
            .flatMap(contentOf)
            .filter(item => item.type === 'tool_use' && commitTools.includes(item.name))
            .map(item => item.id),
    );
    const shas = messages
        .filter(message => /** @type {{ type?: string }} */ (message)?.type === 'user')
        .flatMap(contentOf)
        // `.is_error | not` of jq: only a missing, null, or false `is_error` is a success.
        .filter(
            item =>
                item.type === 'tool_result'
                && (item.is_error === undefined || item.is_error === null || item.is_error === false)
                && uses.has(item.tool_use_id),
        )
        .map(item => resultText(item.content))
        .map(text => {
            try {
                return JSON.parse(text)?.commit?.sha;
            } catch {
                return undefined;
            }
        })
        .filter(sha => typeof sha === 'string' && /^[0-9a-f]{40}$/u.test(sha));
    return [...new Set(shas)].sort();
}

/**
 * @param {string} file
 * @returns {Promise<unknown[] | null>} The messages, or null when the file cannot be read.
 */
async function readExecution(file) {
    if (file === '') {
        return null;
    }
    try {
        // One leading byte order mark is skipped, as `jq` skipped it.
        const messages = parseJson(await readFile(file, 'utf8'));
        return Array.isArray(messages) ? messages : null;
    } catch {
        return null;
    }
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function cursorFixCommit(io, { client }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const before = io.required('before');
    let messages = await readExecution(io.input('execution-file'));
    /** @type {string[]} */
    let commits = [];
    if (messages !== null) {
        try {
            commits = recordedCommits(messages);
        } catch {
            // An unreadable record goes to the same checks as an unreadable file.
            messages = null;
        }
    }
    if (messages === null) {
        io.warning('The workflow cannot read the execution file of the Claude step.');
    }
    const after = (await github.get(`/repos/${repository}/git/ref/heads/${io.required('branch')}`)).object.sha;
    let state = 'unverified';
    let sha = before;
    let reason = '';
    if (commits.length === 0) {
        if (after === before) {
            state = 'none';
        } else if (messages === null) {
            reason = `The workflow cannot read the commits of this run, and the branch tip is \`${after}\`.`;
        } else {
            reason = `This run made no commit, but the branch tip is \`${after}\`.`;
        }
    } else if (commits.length > 1) {
        reason = `This run made ${commits.length} commits, not one: ${commits.join(' ')}.`;
    } else if (after !== commits[0]) {
        reason = `The branch tip \`${after}\` is not the commit \`${commits[0]}\` of this run.`;
    } else {
        const commit = await github.get(`/repos/${repository}/commits/${after}`);
        const parents = commit.parents.map((/** @type {{ sha: string }} */ parent) => parent.sha);
        if (parents.length !== 1 || parents[0] !== before) {
            reason = `The commit \`${after}\` of this run is not a direct child of the reviewed commit.`;
        } else if (commit.commit.verification?.verified !== true) {
            reason = `GitHub does not verify the signature of the commit \`${after}\` of this run.`;
        } else if (commit.author?.login !== 'claude[bot]' || commit.author.type !== 'Bot') {
            reason = `The Claude GitHub App is not the author of the commit \`${after}\` of this run.`;
        } else {
            state = 'verified';
            sha = after;
        }
    }
    io.info(`Commit state: ${state}. ${reason}`);
    io.output('state', state);
    io.output('sha', sha);
    io.output('tip', after);
    io.output('reason', reason);
    if (state === 'unverified') {
        await needsHuman(
            github,
            repository,
            io.required('pr'),
            `**NEEDS HUMAN**: the Cursor fix run (${io.required('run-url')}) cannot tie the branch tip to its commit.\n${reason}\n\n`
                + `The workflow resolved no threads. Examine the branch tip and the open Cursor threads.\n\n${signature}`,
        );
        throw new Error(reason);
    }
}

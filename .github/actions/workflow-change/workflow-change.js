// Workflow Change: label a PR whose head changes a workflow, an action, or the agent configuration,
// and fail the check, so the maintainer reviews the change.
// Only the PR number, the repository, and the base and head SHAs are inputs.
// The PR title, body, and branch name are never used, and no PR code is checked out.

/** The directories of the watched paths. `watchedPath` is the only list of watched paths. */
export const watchedDirectories = ['.github/workflows/', '.github/actions/', '.claude/', '.agents/', '.cursor/'];
/** The watched files. */
export const watchedFiles = ['AGENTS.md', 'CLAUDE.md', '.mcp.json', 'renovate.json', '.github/CODEOWNERS'];
/** The compare view lists at most 300 files. */
export const compareFileLimit = 300;
/** The commit API lists at most 3000 files. */
export const commitFileLimit = 3000;
/** The job checks at most 250 commits, as the PR commits endpoint lists, so it ends within its timeout. */
export const commitLimit = 250;

export const label = {
    name: 'workflow-change',
    color: 'B60205',
    description: 'The PR changes a GitHub Actions workflow or the agent configuration',
};

/**
 * @param {string} path
 * @returns {boolean}
 */
export function watchedPath(path) {
    return watchedDirectories.some(directory => path.startsWith(directory)) || watchedFiles.includes(path);
}

/**
 * A rename keeps the old path in `previous_filename`: a move out of a watched directory counts too.
 * @param {{ filename?: string, previous_filename?: string }} file
 * @returns {boolean}
 */
export function watched(file) {
    return watchedPath(file.filename ?? '') || watchedPath(file.previous_filename ?? '');
}

/**
 * @param {{ status: string, filename: string, previous_filename?: string }} file
 * @returns {string}
 */
export function fileLine(file) {
    return `${file.status} ${file.filename}${file.previous_filename === undefined ? '' : ` (from ${file.previous_filename})`}`;
}

/**
 * The watched entries of a recursive tree, as sorted `path mode sha` lines.
 * @param {{ tree: { path: string, mode: string, type: string, sha: string }[] }} tree
 * @returns {string[]}
 */
export function watchedEntries(tree) {
    return tree.tree
        .filter(entry => entry.type === 'blob' || entry.type === 'commit')
        .filter(entry => watchedPath(entry.path))
        .map(entry => `${entry.path} ${entry.mode} ${entry.sha}`)
        .sort();
}

/**
 * @param {any} commit The first page of a commit.
 * @returns {string}
 */
function commitLine(commit) {
    const author = commit.author?.login ?? commit.commit.author.name;
    const committer = commit.committer?.login ?? commit.commit.committer.name;
    return `${commit.sha} (author ${author}, committer ${committer})`;
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function workflowChange(io, { client }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const number = io.required('number');
    const baseSha = io.required('base-sha');
    const headSha = io.required('head-sha');

    // The three-dot compare view diffs the head SHA with its merge base, as the PR's diff does.
    // Its first page lists up to 300 files and the first 100 commits, oldest first. Later pages list only commits.
    // When the file list shows a watched file, the job labels the PR before it reads those pages,
    // so a failed page keeps the label.
    const compareUrl = `/repos/${repository}/compare/${baseSha}...${headSha}?per_page=100`;
    const first = await github.get(`${compareUrl}&page=1`);
    // An unreadable compare view never passes the check: the job fails without a decision.
    if (first === null || typeof first !== 'object' || Array.isArray(first) || !Array.isArray(first.files ?? [])) {
        throw new Error(`The compare view of ${baseSha}...${headSha} has no readable file list.`);
    }
    /** @type {any[]} */
    const firstFiles = first.files ?? [];
    const files = firstFiles.filter(watched).map(fileLine);
    const fileCount = firstFiles.length;
    // Below the limit, the list is complete. At 300 files, it may omit files. The job then reads each commit's files.
    const atLimit = fileCount >= compareFileLimit;
    if (files.length === 0 && !atLimit) {
        io.info(`PR #${number} at ${headSha} changes no workflow or agent configuration file.`);
        return;
    }

    /** @type {number} */
    const total = first.total_commits;
    let scanned = false;
    /** @type {string[]} */
    let touching = [];
    /** @type {string[]} */
    let atFileLimit = [];
    /** @type {string | null} */
    let lookupError = null;
    let checked = 0;

    // A failed compare page or commit-file request does not fail the step here:
    // the job labels the PR, names the lookup, and fails at the end.
    async function scanCommits() {
        /** @type {string[]} */
        let commits = first.commits.map(/** @param {{ sha: string }} commit */ commit => commit.sha);
        for (let page = 2; commits.length < commitLimit && (page - 1) * 100 < total; page++) {
            const comparePage = `${compareUrl}&page=${page}`;
            /** @type {string[]} */
            let more;
            try {
                more = (await github.get(comparePage)).commits.map(
                    /** @param {{ sha: string }} commit */ commit => commit.sha,
                );
            } catch {
                lookupError = comparePage;
                return;
            }
            if (more.length === 0) {
                break;
            }
            commits = [...commits, ...more];
        }
        commits = commits.slice(0, commitLimit);
        checked = commits.length;
        touching = [];
        atFileLimit = [];
        for (const sha of commits) {
            // One request per commit page: 300 files per page, up to 3000.
            const commitUrl = `/repos/${repository}/commits/${sha}?per_page=100`;
            // A page without a file list is a failed lookup, as the `jq` error was: the job labels the PR.
            try {
                const pages = await github.pages(commitUrl);
                const commitFiles = pages.flatMap(page => {
                    if (!Array.isArray(page?.files)) {
                        throw new TypeError(`${commitUrl} has no file list.`);
                    }
                    return page.files;
                });
                if (commitFiles.some(watched)) {
                    touching.push(commitLine(pages[0]));
                } else if (commitFiles.length >= commitFileLimit) {
                    atFileLimit.push(pages[0].sha);
                }
            } catch {
                lookupError = commitUrl;
                return;
            }
        }
    }

    // The three-dot compare diffs the head with its merge base, not the base branch tip.
    // The head is clean when every watched path matches the merge base,
    // including an edit that a later commit restored.
    /** @returns {Promise<boolean>} */
    async function watchedPathsMatch() {
        const mergeBase = first.merge_base_commit?.sha;
        if (mergeBase === undefined) {
            lookupError = `${compareUrl}&page=1 (no merge_base_commit.sha)`;
            return false;
        }
        // The order of the shell: both commits, both trees, the truncation check, and then the watched entries.
        /** @type {string[]} */
        const treePaths = [];
        for (const sha of [mergeBase, headSha]) {
            const commitPath = `/repos/${repository}/git/commits/${sha}`;
            try {
                treePaths.push(`/repos/${repository}/git/trees/${(await github.get(commitPath)).tree.sha}?recursive=1`);
            } catch {
                lookupError = commitPath;
                return false;
            }
        }
        /** @type {any[]} */
        const trees = [];
        for (const treePath of treePaths) {
            try {
                trees.push(await github.get(treePath));
            } catch {
                lookupError = treePath;
                return false;
            }
        }
        // The shell names the tree of the merge base when either tree is truncated.
        if (trees.some(tree => tree?.truncated === true)) {
            lookupError = `${treePaths[0]} (truncated)`;
            return false;
        }
        /** @type {string[][]} */
        const entries = [];
        for (const [index, tree] of trees.entries()) {
            try {
                entries.push(watchedEntries(tree));
            } catch {
                lookupError = treePaths[index];
                return false;
            }
        }
        if (entries[0].join('\n') !== entries[1].join('\n')) {
            return false;
        }
        io.info(`PR #${number} at ${headSha} changes ${fileCount} or more files.`);
        io.info(`Every watched path matches at the merge base ${mergeBase} and the event head.`);
        io.info('An earlier commit edited a watched path and a later commit restored it.');
        return true;
    }

    // At the compare cap, with no watched file in the truncated list, read the commits first.
    // Pass when every commit's file list is complete and none are watched.
    // Do not remove a label that an earlier run added.
    // A commit at the 3000-file cap, or a PR with more than 250 commits, stays unverified
    // unless the watched paths of the head match the merge base.
    if (files.length === 0) {
        await scanCommits();
        scanned = true;
        if (
            lookupError === null
            && touching.length === 0
            && atFileLimit.length === 0
            && total > 0
            && total <= commitLimit
            && checked === total
        ) {
            io.info(`PR #${number} at ${headSha} changes ${fileCount} or more files.`);
            io.info("Each commit's file list is complete, and none are workflow or agent configuration files.");
            return;
        }
        if (lookupError === null && touching.length > 0 && (await watchedPathsMatch())) {
            return;
        }
    }

    // Label before the remaining requests: a failed page, a timeout, or a rate limit keeps the label.
    // The label update also sets the description of an existing label. Its failure does not stop the job.
    try {
        await github.post(`/repos/${repository}/labels`, label);
    } catch {
        try {
            await github.patch(`/repos/${repository}/labels/${label.name}`, {
                color: label.color,
                description: label.description,
            });
        } catch {
            // The label exists or cannot be changed: adding it to the PR below decides.
        }
    }
    await github.post(`/repos/${repository}/issues/${number}/labels`, { labels: [label.name] });

    /** @type {string[]} */
    const head = [
        files.length > 0 ? '## Workflow and agent configuration files changed' : '## File list may be incomplete',
        '',
        `Head: ${headSha}`,
        '',
    ];
    if (files.length > 0) {
        head.push('```text', ...files, '```', '');
    }
    if (atLimit) {
        head.push(
            `The compare view lists ${fileCount} files, its limit, so it may omit files.`,
            'Check the full diff of the PR by hand.',
            '',
        );
    }
    if (lookupError !== null) {
        head.push(`Could not read \`${lookupError}\`.`, 'The full diff could not be verified.', '');
    }
    io.summary(`${head.join('\n')}\n`);

    // The cap path above already read the commits when the compare list showed no watched file.
    if (!scanned) {
        await scanCommits();
    }

    /** @type {string[]} */
    const commits = [files.length > 0 ? '## Commits that change them' : '## Commits that changed watched files', ''];
    if (touching.length > 0) {
        if (files.length === 0) {
            commits.push(
                'The listed files of the head do not show these changes:',
                'a later commit may have reverted them, or the compare view omitted the files.',
                'Check whether a workflow or agent run used one of these revisions.',
                '',
            );
        }
        commits.push('```text', ...touching, '```');
    } else if (atFileLimit.length > 0) {
        commits.push('No checked commit lists a change to a workflow or agent configuration file.');
    } else {
        commits.push('No checked commit changes a workflow or agent configuration file.');
    }
    if (atFileLimit.length > 0) {
        commits.push(
            '',
            'These commits list 3000 files, the limit of the commit API, so they may omit files.',
            'Check their full diffs by hand.',
            '',
            '```text',
            ...atFileLimit,
            '```',
        );
    }
    if (total > checked) {
        commits.push(
            '',
            `The PR has ${total} commits, and the job checked only the first ${checked}.`,
            'Check the other commits by hand.',
        );
    }
    commits.push('');
    if (files.length > 0) {
        commits.push(
            "This PR's own workflow runs had access to the repository secrets,",
            'and the agent runs on its branch used its agent configuration.',
            'Review the change. If nobody expected it, rotate the secrets.',
        );
    } else {
        commits.push(
            'The listed files of the head change no workflow or agent configuration file.',
            'Check the full diff before merging.',
        );
    }
    if (lookupError !== null) {
        commits.push('', `Could not read \`${lookupError}\`.`, 'The full diff could not be verified.');
    }
    io.summary(`${commits.join('\n')}\n`);

    if (lookupError !== null) {
        throw new Error(
            `Could not read ${lookupError}. The workflow-change label was applied. Check the full diff before merging.`,
        );
    }
    if (files.length > 0 || touching.length > 0) {
        throw new Error(
            `PR #${number} at ${headSha} changes workflow or agent configuration files. Review them before merging.`,
        );
    }
    throw new Error(
        `PR #${number} at ${headSha} changes ${fileCount} or more files, and the full diff could not be verified. `
            + 'Check it for workflow or agent configuration changes before merging.',
    );
}

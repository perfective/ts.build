// Install the dependencies before Claude starts, without lifecycle scripts and without the tokens of the job.
// The jobs have `id-token: write`, so the runner gives each step `ACTIONS_ID_TOKEN_REQUEST_URL`
// and `ACTIONS_ID_TOKEN_REQUEST_TOKEN`, which can request an OIDC token and then the Claude App token.
// npm runs with an allowlist of variables, not the environment of the step:
// that also drops `GITHUB_TOKEN`, `GH_TOKEN`, and any other variable of the runner.

const commitTools = '--disallowedTools mcp__github_file_ops__commit_files mcp__github_file_ops__delete_files';

export const notes = {
    installed: 'The dependencies are installed.',
    eresolve: [
        'Both `npm ci` and `npm install` failed with `ERESOLVE`, so the dependencies are not installed.',
        'Run `npm install` to see the error.',
        'When the `update-dependency` skill allows `npm install --force` for this error',
        '(for example, a `@perfective/build` update that raises its peer ranges),',
        'follow its steps: change the ranges in `package.json`, run `npm install --force`,',
        'check that `npm ls --all` reports no `invalid` package, check that `npm ci` passes,',
        'and run the full verification. Commit only when each of these checks passes.',
        'Otherwise, do not commit anything in this run, `package-lock.json` included,',
        'and any other instruction to commit does not apply:',
        'report the error as **NEEDS HUMAN** with what has to change first',
        '(for example, a peer dependency that needs another update to land first).',
        'Do not use `--legacy-peer-deps`.',
    ].join(' '),
    failed: [
        'Both `npm ci` and `npm install` failed, so the dependencies are not installed, and lint and the build cannot run.',
        'Do not commit anything in this run, `package-lock.json` included:',
        'the commit tools are off, and any other instruction to commit does not apply.',
        'Run `npm install` to see the error, and report it as **NEEDS HUMAN** with what has to change first',
        '(for example, a peer dependency that needs another update to land first).',
        'Do not work around it with `--force` or `--legacy-peer-deps`.',
    ].join(' '),
    failedShort: [
        'Both `npm ci` and `npm install` failed, so the dependencies are not installed, and lint and the build cannot run.',
        'Do not commit anything in this run: the commit tools are off.',
        'Report the error as **NEEDS HUMAN**.',
    ].join(' '),
};

/**
 * The environment of npm: only `PATH`, `HOME`, `CI`, and `npm_config_ignore_scripts`.
 * @param {NodeJS.ProcessEnv} env
 * @returns {Record<string, string>}
 */
export function isolatedEnv(env) {
    return { PATH: env.PATH ?? '', HOME: env.HOME ?? '', CI: 'true', npm_config_ignore_scripts: 'true' };
}

/**
 * Claude arguments that add the note to the system prompt.
 * The note also goes into the system prompt, because the Claude workflow has no prompt input.
 * Single quotes: the notes have backticks and no single quotes.
 * @param {string} note
 * @returns {string}
 */
function appendNote(note) {
    return `--append-system-prompt '${note}'`;
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {import('../lib/exec.js').Exec} dependencies.exec
 */
export async function npmInstall(io, { exec }) {
    const mode = io.input('on-failure') || 'report-eresolve';
    if (!['fail', 'report', 'report-eresolve'].includes(mode)) {
        throw new Error(`Unknown on-failure value: ${mode}`);
    }
    const env = isolatedEnv(io.env);
    const npm = (/** @type {string[]} */ args) => exec('npm', args, { env, stream: true });

    if ((await npm(['ci', '--ignore-scripts'])).code === 0) {
        io.output('note', notes.installed);
        io.output('failed', 'false');
        return;
    }
    if (mode === 'fail') {
        throw new Error('npm ci failed.');
    }
    // Renovate can push a lockfile that `npm ci` rejects; `npm install` then fixes it.
    const install = await npm(['install', '--ignore-scripts']);
    if (install.code === 0) {
        io.output('note', notes.installed);
        io.output('failed', 'false');
        return;
    }
    // The job goes on, so Claude reports the error instead of the job stopping before Claude starts.
    io.output('failed', 'true');
    // Only an `ERESOLVE` error can need `npm install --force`.
    if (
        mode === 'report-eresolve'
        && /^npm (?:error|ERR!) code ERESOLVE$/mu.test(`${install.stdout}\n${install.stderr}`)
    ) {
        io.warning('npm could not resolve the peer dependencies. Claude reports the error.');
        io.output('note', notes.eresolve);
        // The commit tools stay on: Claude can commit an update that the skill makes with `--force`.
        io.output('claude-args', appendNote(notes.eresolve));
        return;
    }
    io.warning('npm could not install the dependencies. Claude reports the error.');
    const note = mode === 'report' ? notes.failedShort : notes.failed;
    io.output('note', note);
    // Without the commit tools, no instruction in the prompt or the skill can commit.
    io.output('claude-args', `${commitTools} ${appendNote(note)}`);
}

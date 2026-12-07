// Run one npm command of the build: `npm ci --ignore-scripts` or `npm run <script>`.
// The output streams to the log, and a failed command fails the step with its exit code.
// npm runs in `bash -e`, the shell of a `run:` step, so the step keeps the shell behavior:
// bash reads a `BASH_ENV` file that an earlier step wrote to `GITHUB_ENV`, and exits 127 when it cannot find npm.
import { ExitCodeError } from '../lib/core.js';

/** The commands that the build runs. A script name has no space, so it cannot add another argument. */
const scriptPattern = /^[a-z0-9:_-]+$/u;

/**
 * The npm arguments of a command.
 * @param {string} command `ci` or `run <script>`.
 * @returns {string[]}
 */
export function npmArgs(command) {
    if (command === 'ci') {
        // Only the optional macOS `fsevents` package has an install script.
        return ['ci', '--ignore-scripts'];
    }
    const [verb, script, ...rest] = command.split(/\s+/u);
    if (verb !== 'run' || script === undefined || rest.length > 0 || !scriptPattern.test(script)) {
        throw new Error(`Bad npm command: ${command}`);
    }
    return ['run', script];
}

/**
 * The variables that the runner gives a JavaScript action and not a `run:` step:
 * the input of this action, and the Actions runtime token and service URLs (artifacts, cache, results).
 * Another `INPUT_*` variable, for example one that a build step wrote to `GITHUB_ENV`, stays, as in a `run:` step.
 * See `NodeScriptActionHandler.cs` and `ScriptHandler.cs` in `actions/runner`.
 */
export const actionOnlyVariables = [
    'INPUT_COMMAND',
    'ACTIONS_RUNTIME_URL',
    'ACTIONS_RUNTIME_TOKEN',
    'ACTIONS_CACHE_URL',
    'ACTIONS_RESULTS_URL',
    'ACTIONS_CACHE_SERVICE_V2',
    'ACTIONS_CACHE_MODE',
];

/**
 * The environment of a `run:` step: the environment of the action without the action-only variables,
 * so the scripts of the package get no more credentials than the shell steps gave them.
 * @param {NodeJS.ProcessEnv} env
 * @returns {NodeJS.ProcessEnv}
 */
export function stepEnv(env) {
    return Object.fromEntries(Object.entries(env).filter(([name]) => !actionOnlyVariables.includes(name)));
}

/**
 * The `bash` arguments that run npm with the given arguments, as the `run:` step `npm <args>` did.
 * `"$@"` passes each argument as it is, so bash does not split or expand it.
 * @param {string[]} args
 * @returns {string[]}
 */
export function bashArgs(args) {
    return ['-e', '-c', 'npm "$@"', 'npm', ...args];
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {import('../lib/exec.js').Exec} dependencies.exec
 * @param {string} dependencies.cwd The checkout.
 */
export async function npmRun(io, { exec, cwd }) {
    const args = npmArgs(io.required('command'));
    // Only the exit code counts: the output goes to the log, and the action keeps no copy of it.
    const result = await exec('bash', bashArgs(args), { cwd, env: stepEnv(io.env), stream: true, keep: false });
    if (result.code !== 0) {
        throw new ExitCodeError(`npm ${args.join(' ')} exited ${result.code}.`, result.code);
    }
}

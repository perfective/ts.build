import assert from 'node:assert/strict';
import { mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { ExitCodeError, run as coreRun } from '../lib/core.js';
import { exec } from '../lib/exec.js';
import { fakeIo } from '../lib/testing.js';
import { actionOnlyVariables, bashArgs, npmArgs, npmRun, stepEnv } from './npm-run.js';

/** The bash of a `run:` step. Ubuntu and macOS both have it at this path. */
const bashPath = '/bin/bash';

/**
 * The real `exec`, with the streamed output collected instead of written to the log of the test.
 * @param {string[]} lines
 * @returns {import('../lib/exec.js').Exec}
 */
function logged(lines) {
    const stream = { write: chunk => lines.push(chunk.toString('utf8')), once: () => undefined };
    return (command, args, options) => exec(command, args, { ...options, log: { stdout: stream, stderr: stream } });
}

describe('npmArgs', () => {
    it('installs without scripts or runs one script', () => {
        assert.deepEqual(npmArgs('ci'), ['ci', '--ignore-scripts']);
        assert.deepEqual(npmArgs('run test:build'), ['run', 'test:build']);
    });

    it('rejects any other command', () => {
        for (const command of ['install', 'run', 'run lint --fix', 'run Lint', 'exec x', 'run a;b']) {
            assert.throws(() => npmArgs(command), { message: `Bad npm command: ${command}` });
        }
    });
});

describe('bashArgs', () => {
    it('passes each npm argument to bash as it is', () => {
        assert.deepEqual(bashArgs(['run', 'a b']), ['-e', '-c', 'npm "$@"', 'npm', 'run', 'a b']);
    });
});

describe('stepEnv', () => {
    it('drops the input and the Actions runtime variables that a run step does not get', () => {
        const env = {
            PATH: '/bin',
            GITHUB_WORKSPACE: '/w',
            ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc',
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc',
            ACTIONS_ORCHESTRATION_ID: 'o',
            INPUT_COMMAND: 'run dist',
            INPUT_PROFILE: 'from GITHUB_ENV',
            ...Object.fromEntries(actionOnlyVariables.map(name => [name, 'secret'])),
        };

        assert.deepEqual(stepEnv(env), {
            PATH: '/bin',
            GITHUB_WORKSPACE: '/w',
            ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc',
            ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'oidc',
            ACTIONS_ORCHESTRATION_ID: 'o',
            INPUT_PROFILE: 'from GITHUB_ENV',
        });
    });
});

describe('npmRun', () => {
    /**
     * @param {string} command
     * @param {number} code
     */
    async function run(command, code) {
        /** @type {unknown[][]} */
        const calls = [];
        const io = fakeIo({ command }, { PATH: '/bin', ACTIONS_RUNTIME_TOKEN: 'secret' });
        /** @type {Error | null} */
        let error = null;
        try {
            await npmRun(io, {
                exec: async (...args) => {
                    calls.push(args);
                    return { code, stdout: '', stderr: '' };
                },
                cwd: '/w',
            });
        } catch (caught) {
            error = /** @type {Error} */ (caught);
        }
        return { calls, error, io };
    }

    it('runs npm in the checkout with the environment of a run step and only streams its output', async () => {
        const { calls, error } = await run('run dist', 0);

        assert.equal(error, null);
        assert.deepEqual(calls, [
            [
                'bash',
                ['-e', '-c', 'npm "$@"', 'npm', 'run', 'dist'],
                {
                    cwd: '/w',
                    env: { PATH: '/bin', GITHUB_OUTPUT: 'output', GITHUB_STEP_SUMMARY: 'summary' },
                    stream: true,
                    keep: false,
                },
            ],
        ]);
    });

    it('fails with the exit code of npm', async () => {
        assert.equal((await run('ci', 1)).error?.message, 'npm ci --ignore-scripts exited 1.');

        const { error } = await run('run lint:build', 2);
        assert.ok(error instanceof ExitCodeError);
        assert.equal(error.message, 'npm run lint:build exited 2.');
        assert.equal(error.exitCode, 2);
        assert.equal(await coreRun(() => Promise.reject(error), fakeIo()), 2);
    });

    /**
     * Run the action with the real `exec` and a stand-in for npm.
     * @param {string} command
     * @param {string | null} npm The stand-in script, or `null` for no npm on the PATH.
     * @param {Record<string, string>} [env]
     */
    async function runReal(command, npm, env = {}) {
        const bin = await mkdtemp(join(tmpdir(), 'npm-run-'));
        try {
            // Only bash and the stand-in are on the PATH, so the real npm cannot run.
            await symlink(bashPath, join(bin, 'bash'));
            if (npm !== null) {
                await writeFile(join(bin, 'npm'), npm, { mode: 0o755 });
            }
            const io = fakeIo({ command }, { PATH: bin, ...env });
            const lines = [];
            const error = await npmRun(io, { exec: logged(lines), cwd: bin }).then(
                () => null,
                caught => caught,
            );
            return { error, output: lines.join('') };
        } finally {
            await rm(bin, { recursive: true, force: true });
        }
    }

    it('reads the BASH_ENV file of an earlier step, as the shell step did', async () => {
        const dir = await mkdtemp(join(tmpdir(), 'npm-run-env-'));
        try {
            const init = join(dir, 'init.sh');
            await writeFile(init, 'export BUILD_VARIANT=release\n');
            // The stand-in is a `sh` script: `sh` does not read BASH_ENV, so only the bash of the action can set the variable.
            const npm = '#!/bin/sh\necho "variant=${BUILD_VARIANT:-unset} args=$*"\n';
            const { error, output } = await runReal('run dist', npm, { BASH_ENV: init });

            assert.equal(error, null);
            assert.equal(output, 'variant=release args=run dist\n');
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    });

    it('fails with 127 when npm is not on the PATH, as the shell step did', async () => {
        const { error } = await runReal('ci', null);

        assert.ok(error instanceof ExitCodeError);
        assert.equal(error.message, 'npm ci --ignore-scripts exited 127.');
        assert.equal(await coreRun(() => Promise.reject(error), fakeIo()), 127);
    });

    it('fails with 128 plus the signal number when a signal stops npm, as the shell step did', async () => {
        const bin = await mkdtemp(join(tmpdir(), 'npm-run-'));
        try {
            // A stand-in for npm that stops itself with SIGTERM.
            await writeFile(join(bin, 'npm'), '#!/bin/sh\nkill -TERM $$\n', { mode: 0o755 });
            const io = fakeIo({ command: 'ci' }, { PATH: `${bin}:/usr/bin:/bin` });

            const error = await npmRun(io, { exec, cwd: bin }).then(
                () => null,
                caught => caught,
            );

            assert.ok(error instanceof ExitCodeError);
            assert.equal(error.message, 'npm ci --ignore-scripts exited 143.');
            assert.equal(await coreRun(() => Promise.reject(error), fakeIo()), 143);
        } finally {
            await rm(bin, { recursive: true, force: true });
        }
    });
});

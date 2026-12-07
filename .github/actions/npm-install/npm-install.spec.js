import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { fakeIo } from '../lib/testing.js';
import { isolatedEnv } from '../lib/npm.js';
import { notes, npmInstall } from './npm-install.js';

const environment = {
    PATH: '/usr/bin',
    HOME: '/home/runner',
    GITHUB_TOKEN: 'secret',
    ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'secret',
};

/**
 * Runs the action with npm exit codes in order.
 * @param {string} mode
 * @param {{ code: number, stdout?: string, stderr?: string }[]} results
 */
async function install(mode, results) {
    const io = fakeIo({ 'on-failure': mode }, environment);
    /** @type {{ args: string[], options: any }[]} */
    const calls = [];
    /** @type {import('../lib/exec.js').Exec} */
    const exec = async (command, args, options) => {
        assert.equal(command, 'npm');
        calls.push({ args, options });
        return { stdout: '', stderr: '', ...results.shift() };
    };
    /** @type {Error | null} */
    let error = null;
    try {
        await npmInstall(io, { exec });
    } catch (caught) {
        error = /** @type {Error} */ (caught);
    }
    return { io, calls, error };
}

describe('isolatedEnv', () => {
    it('keeps only PATH and HOME, and turns off the scripts', () => {
        assert.deepEqual(isolatedEnv(environment), {
            PATH: '/usr/bin',
            HOME: '/home/runner',
            CI: 'true',
            npm_config_ignore_scripts: 'true',
        });
        assert.deepEqual(isolatedEnv({}), { PATH: '', HOME: '', CI: 'true', npm_config_ignore_scripts: 'true' });
    });
});

describe('npmInstall', () => {
    it('runs npm ci in the isolated environment', async () => {
        const { io, calls } = await install('', [{ code: 0 }]);

        assert.deepEqual(calls, [
            { args: ['ci', '--ignore-scripts'], options: { env: isolatedEnv(environment), stream: true } },
        ]);
        assert.deepEqual(io.outputs, { note: notes.installed, failed: 'false' });
    });

    it('fails when npm ci fails and the mode is fail', async () => {
        const { error, calls } = await install('fail', [{ code: 1 }]);

        assert.equal(error?.message, 'npm ci failed.');
        assert.equal(calls.length, 1);
    });

    it('falls back to npm install', async () => {
        const { io, calls } = await install('report', [{ code: 1 }, { code: 0 }]);

        assert.deepEqual(
            calls.map(call => call.args),
            [
                ['ci', '--ignore-scripts'],
                ['install', '--ignore-scripts'],
            ],
        );
        assert.deepEqual(io.outputs, { note: notes.installed, failed: 'false' });
    });

    it('keeps the commit tools after an ERESOLVE error', async () => {
        const { io } = await install('report-eresolve', [
            { code: 1 },
            { code: 1, stderr: 'npm error code ERESOLVE\n' },
        ]);

        assert.deepEqual(io.outputs, {
            'failed': 'true',
            'note': notes.eresolve,
            'claude-args': `--append-system-prompt '${notes.eresolve}'`,
        });
        assert.deepEqual(io.lines, [
            '::warning::npm could not resolve the peer dependencies. Claude reports the error.',
        ]);
        assert.ok(!notes.eresolve.includes("'"));
    });

    it('reads the old npm error format', async () => {
        const { io } = await install('', [{ code: 1 }, { code: 1, stdout: 'npm ERR! code ERESOLVE\n' }]);

        assert.equal(io.outputs.note, notes.eresolve);
    });

    it('takes away the commit tools after another error', async () => {
        const { io } = await install('report-eresolve', [{ code: 1 }, { code: 1, stderr: 'npm error code E404\n' }]);

        assert.deepEqual(io.outputs, {
            'failed': 'true',
            'note': notes.failed,
            'claude-args':
                '--disallowedTools mcp__github_file_ops__commit_files mcp__github_file_ops__delete_files '
                + `--append-system-prompt '${notes.failed}'`,
        });
        assert.deepEqual(io.lines, ['::warning::npm could not install the dependencies. Claude reports the error.']);
        assert.ok(!notes.failed.includes("'"));
    });

    it('reports any failure without the ERESOLVE path in the report mode', async () => {
        const { io } = await install('report', [{ code: 1 }, { code: 1, stderr: 'npm error code ERESOLVE\n' }]);

        assert.equal(io.outputs.note, notes.failedShort);
        assert.ok(io.outputs['claude-args'].startsWith('--disallowedTools '));
        assert.ok(!notes.failedShort.includes("'"));
    });

    it('rejects an unknown mode', async () => {
        const { error, calls } = await install('ignore', []);

        assert.equal(error?.message, 'Unknown on-failure value: ignore');
        assert.equal(calls.length, 0);
    });
});

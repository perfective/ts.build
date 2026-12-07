import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { fakeIo } from '../lib/testing.js';
import { describeRun, publishBump } from './publish-bump.js';

describe('describeRun', () => {
    it('describes a bump on a new branch from a label', () => {
        assert.equal(
            describeRun({ version: '1.2.0', bumped: true, resume: false, event: 'issues', author: '', body: '' }),
            'The workflow set the version in `package.json` and `package-lock.json` to `1.2.0`\n'
                + 'with `npm version`, and it changed nothing else in those files.\n'
                + 'Leave those edits as they are, and include both files in the commit.\n'
                + '\n'
                + 'The branch does not exist yet: the first commit creates it from `main`.',
        );
    });

    it('quotes the request of a follow-up on the existing branch', () => {
        assert.equal(
            describeRun({
                version: '1.2.0',
                bumped: false,
                resume: true,
                event: 'issue_comment',
                author: 'm',
                body: '@claude fix the date',
            }),
            '`package.json` on this branch is already `1.2.0`.\n'
                + 'Do not change `package.json` or `package-lock.json`.\n'
                + '\n'
                + 'The branch already exists: this run continues the same Publish PR. Do not start over.\n'
                + '\n'
                + 'The maintainer @m asked on the Publish PR (this request defines the task):\n'
                + '\n'
                + '~~~~text\n'
                + '@claude fix the date\n'
                + '~~~~',
        );
    });
});

describe('publishBump', () => {
    /** @type {string} */
    let cwd;

    before(async () => {
        cwd = await mkdtemp(join(tmpdir(), 'publish-bump-'));
        // A byte order mark, which jq read: the version checks still run.
        await writeFile(join(cwd, 'package.json'), `\uFEFF${JSON.stringify({ version: '1.1.0' })}`);
    });

    after(async () => {
        await rm(cwd, { recursive: true, force: true });
    });

    /**
     * @param {Record<string, string>} inputs
     * @param {Record<string, { code: number, stdout?: string, stderr?: string }>} results By command.
     */
    async function bump(inputs, results) {
        const io = fakeIo(
            { version: '1.2.0', event: 'issue_comment', resume: 'true', author: 'm', ...inputs },
            { PATH: '/bin', HOME: '/h', GITHUB_TOKEN: 'secret', INPUT_BODY: '  @claude\n  indented\n' },
        );
        /** @type {{ command: string, args: string[], options: any }[]} */
        const calls = [];
        /** @type {import('../lib/exec.js').Exec} */
        const exec = async (command, args, options) => {
            calls.push({ command, args, options });
            return { stdout: '', stderr: '', ...results[command] };
        };
        /** @type {Error | null} */
        let error = null;
        try {
            await publishBump(io, { exec, cwd });
        } catch (caught) {
            error = /** @type {Error} */ (caught);
        }
        return { io, calls, error };
    }

    it('bumps the version in the isolated environment and reads the last tag', async () => {
        const { io, calls, error } = await bump({}, { npm: { code: 0 }, git: { code: 0, stdout: 'v1.1.0\n' } });

        assert.equal(error, null);
        assert.deepEqual(calls, [
            {
                command: 'npm',
                args: ['version', '1.2.0', '--no-git-tag-version'],
                options: {
                    cwd,
                    env: { PATH: '/bin', HOME: '/h', CI: 'true', npm_config_ignore_scripts: 'true' },
                    stream: true,
                },
            },
            { command: 'git', args: ['describe', '--tags', '--abbrev=0'], options: { cwd } },
        ]);
        assert.equal(io.outputs.bumped, 'true');
        assert.equal(io.outputs['last-tag'], 'v1.1.0');
        assert.ok(io.outputs.text.endsWith('~~~~text\n  @claude\n  indented\n\n~~~~'));
    });

    it('does not bump a version that is already set', async () => {
        const { io, calls } = await bump(
            { version: '1.1.0', event: 'issues', resume: '' },
            { git: { code: 0, stdout: 'v1.0.0' } },
        );

        assert.deepEqual(
            calls.map(call => call.command),
            ['git'],
        );
        assert.equal(io.outputs.bumped, 'false');
        assert.ok(io.outputs.text.endsWith('The branch does not exist yet: the first commit creates it from `main`.'));
    });

    it('fails when npm version fails', async () => {
        assert.equal((await bump({}, { npm: { code: 1 } })).error?.message, 'npm version 1.2.0 exited 1.');
    });

    it('gives an empty last tag for a checkout without a tag', async () => {
        const { io, error } = await bump(
            { version: '1.1.0' },
            { git: { code: 128, stdout: '', stderr: 'fatal: No names found, cannot describe anything.\n' } },
        );

        assert.equal(error, null);
        assert.equal(io.outputs.bumped, 'false');
        assert.equal(io.outputs['last-tag'], '');
        assert.ok(io.outputs.text.length > 0);
        assert.deepEqual(io.lines, [
            'No tag before this release: git describe exited 128: fatal: No names found, cannot describe anything.',
        ]);
    });

    it('reads an empty comment', async () => {
        const io = fakeIo({ version: '1.1.0', event: 'issue_comment' });

        await publishBump(io, { exec: async () => ({ code: 0, stdout: 'v1.0.0', stderr: '' }), cwd });

        assert.ok(io.outputs.text.endsWith('~~~~text\n\n~~~~'));
    });
});

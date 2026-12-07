import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, it } from 'node:test';

import { fakeIo } from '../lib/testing.js';
import { claudeSettings } from './claude-settings.js';

/**
 * @param {string} path
 * @returns {Promise<boolean>}
 */
async function exists(path) {
    try {
        await access(path);
        return true;
    } catch {
        return false;
    }
}

describe('claudeSettings', () => {
    /** @type {string} */
    let cwd;

    beforeEach(async () => {
        cwd = await mkdtemp(join(tmpdir(), 'settings-'));
        await mkdir(join(cwd, '.claude'));
        await writeFile(join(cwd, '.claude', 'settings.json'), '{}');
        await writeFile(join(cwd, '.mcp.json'), '{}');
    });

    afterEach(async () => {
        await rm(cwd, { recursive: true, force: true });
    });

    /**
     * @param {string} tree The output of the tree listing.
     * @param {number} [failing] The exit code of the checkout.
     */
    async function restore(tree, failing = 0) {
        const io = fakeIo({ token: 'job', base: 'main' });
        /** @type {string[][]} */
        const calls = [];
        /** @type {Error | null} */
        let error = null;
        try {
            await claudeSettings(io, {
                exec: async (command, args) => {
                    calls.push([command, ...args]);
                    const code = args.includes('checkout') ? failing : 0;
                    return {
                        code,
                        stdout: args.includes('ls-tree') ? tree : '',
                        stderr: code === 0 ? '' : 'error: pathspec\n',
                    };
                },
                cwd,
            });
        } catch (caught) {
            error = /** @type {Error} */ (caught);
        }
        return { io, calls, error };
    }

    it('fetches the default branch and restores its settings files', async () => {
        const { io, calls } = await restore('.claude/settings.json\n.github/x.yaml\n.mcp.json\nsrc/.claude/a\n');

        assert.equal(io.lines.length, 1);
        assert.ok(io.lines[0].startsWith('::add-mask::'));
        assert.deepEqual(calls[0].slice(3), [
            'fetch',
            '--no-tags',
            '--depth=1',
            'origin',
            '+refs/heads/main:refs/remotes/origin/main',
        ]);
        assert.deepEqual(calls.slice(1), [
            ['git', 'ls-tree', '-r', '--name-only', 'origin/main'],
            ['git', 'checkout', 'origin/main', '--', '.claude/settings.json', '.mcp.json'],
        ]);
        assert.equal(await exists(join(cwd, '.claude')), false);
        assert.equal(await exists(join(cwd, '.mcp.json')), false);
    });

    it('removes the settings files that the default branch does not have', async () => {
        const { calls } = await restore('src/a.js\n');

        assert.equal(calls.length, 2);
        assert.equal(await exists(join(cwd, '.claude')), false);
    });

    it('removes a .mcp.json directory and a .claude file of the PR checkout', async () => {
        await rm(join(cwd, '.claude'), { recursive: true });
        await rm(join(cwd, '.mcp.json'));
        await writeFile(join(cwd, '.claude'), '{}');
        await mkdir(join(cwd, '.mcp.json'));
        await writeFile(join(cwd, '.mcp.json', 'servers.json'), '{}');

        const { error } = await restore('src/a.js\n');

        assert.equal(error, null);
        assert.equal(await exists(join(cwd, '.claude')), false);
        assert.equal(await exists(join(cwd, '.mcp.json')), false);
    });

    it('fails when git fails', async () => {
        const { error } = await restore('.mcp.json\n', 1);

        assert.equal(error?.message, 'git checkout exited 1: error: pathspec');
    });
});

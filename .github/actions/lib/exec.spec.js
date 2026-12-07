import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { exec } from './exec.js';

const node = process.execPath;

describe('exec', () => {
    it('passes the input and returns the output and the exit code', async () => {
        const script =
            'process.stdin.pipe(process.stdout); process.stderr.write("warn"); process.stdin.on("end", () => process.exit(3));';

        assert.deepEqual(await exec(node, ['-e', script], { input: 'data' }), {
            code: 3,
            stdout: 'data',
            stderr: 'warn',
        });
    });

    it('runs in the given environment and directory', async () => {
        const result = await exec(
            node,
            ['-e', 'console.log(process.env.ONLY ?? "", process.env.PATH === undefined, process.cwd())'],
            {
                env: { ONLY: 'yes' },
                cwd: '/',
            },
        );

        assert.equal(result.stdout, 'yes true /\n');
    });

    it('writes the output to the log when it streams', async () => {
        /** @type {string[]} */
        const out = [];
        /** @type {string[]} */
        const err = [];
        const log = {
            stdout: { write: (/** @type {Buffer} */ chunk) => out.push(String(chunk)) },
            stderr: { write: (/** @type {Buffer} */ chunk) => err.push(String(chunk)) },
        };

        const result = await exec(node, ['-e', 'process.stdout.write("out"); process.stderr.write("err");'], {
            stream: true,
            log,
        });

        assert.deepEqual(result, { code: 0, stdout: 'out', stderr: 'err' });
        assert.equal(out.join(''), 'out');
        assert.equal(err.join(''), 'err');
    });

    it('returns 1 for a signal', async () => {
        const result = await exec(node, ['-e', 'process.kill(process.pid, "SIGTERM")']);

        assert.equal(result.code, 1);
    });

    it('rejects when the command cannot start', async () => {
        await assert.rejects(exec('/nonexistent/command', []), { code: 'ENOENT' });
    });
});

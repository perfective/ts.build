import assert from 'node:assert/strict';
import { Writable } from 'node:stream';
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

    it('gives a command without an input an empty standard input that is not a socket', async () => {
        // `bash -c` reads `BASH_ENV` only when its input is not a socket.
        const script =
            'const s = require("node:fs").fstatSync(0); process.stdout.write(`${s.isSocket()} ${require("node:fs").readFileSync(0).length}`);';

        assert.deepEqual(await exec(node, ['-e', script]), { code: 0, stdout: 'false 0', stderr: '' });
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

    it('writes the output only to the log when it streams without keeping it', async () => {
        /** @type {string[]} */
        const out = [];
        /** @type {string[]} */
        const err = [];
        const log = {
            stdout: { write: (/** @type {Buffer} */ chunk) => out.push(String(chunk)) },
            stderr: { write: (/** @type {Buffer} */ chunk) => err.push(String(chunk)) },
        };

        const result = await exec(
            node,
            ['-e', 'process.stdout.write("out"); process.stderr.write("err"); process.exit(2);'],
            { stream: true, keep: false, log },
        );

        assert.deepEqual(result, { code: 2, stdout: '', stderr: '' });
        assert.equal(out.join(''), 'out');
        assert.equal(err.join(''), 'err');
    });

    it('returns 128 plus the number of a signal, as a shell does', async () => {
        assert.equal((await exec(node, ['-e', 'process.kill(process.pid, "SIGTERM")'])).code, 143);
        assert.equal((await exec(node, ['-e', 'process.kill(process.pid, "SIGKILL")'])).code, 137);
    });

    it('waits for a slow log to drain before it reads more output', async () => {
        /** @type {Buffer[]} */
        const written = [];
        let most = 0;
        const slow = new Writable({
            highWaterMark: 1024,
            write(chunk, _encoding, done) {
                written.push(chunk);
                setTimeout(done, 1);
            },
        });
        const log = {
            stdout: {
                write: (/** @type {Buffer} */ chunk) => {
                    const ready = slow.write(chunk);
                    most = Math.max(most, slow.writableLength);
                    return ready;
                },
                once: (/** @type {'drain'} */ event, /** @type {() => void} */ listener) => slow.once(event, listener),
            },
            stderr: process.stderr,
        };
        const size = 2 * 1024 * 1024;

        const result = await exec(node, ['-e', `process.stdout.write(Buffer.alloc(${size}, 97));`], {
            stream: true,
            keep: false,
            log,
        });
        await new Promise(resolve => {
            slow.end(resolve);
        });

        assert.equal(result.code, 0);
        assert.equal(Buffer.concat(written).length, size);
        // One pipe read at most is queued past the high-water mark, never the whole output.
        assert.ok(most <= 256 * 1024, `queued ${most} bytes`);
    });

    it('rejects when the command cannot start', async () => {
        await assert.rejects(exec('/nonexistent/command', []), { code: 'ENOENT' });
    });
});

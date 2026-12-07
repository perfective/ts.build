import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, it } from 'node:test';

import { createIo, escapeData, ExitCodeError, inputVariable, run } from './core.js';
import { fakeIo } from './testing.js';

describe('escapeData', () => {
    it('escapes the characters that end or break a workflow command', () => {
        assert.equal(escapeData('100%\r\nnext'), '100%25%0D%0Anext');
    });
});

describe('inputVariable', () => {
    it('upper-cases the name and keeps hyphens', () => {
        assert.equal(inputVariable('package-name'), 'INPUT_PACKAGE-NAME');
        assert.equal(inputVariable('two words'), 'INPUT_TWO_WORDS');
    });
});

describe('createIo', () => {
    it('reads trimmed inputs', () => {
        const io = fakeIo({ name: '  value \n' });

        assert.equal(io.input('name'), 'value');
        assert.equal(io.input('missing'), '');
        assert.equal(io.required('name'), 'value');
    });

    it('reads raw inputs', () => {
        const io = fakeIo({ name: '  value \n' });

        assert.equal(io.raw('name'), '  value \n');
        assert.equal(io.raw('missing'), '');
    });

    it('fails on a missing required input', () => {
        assert.throws(() => fakeIo().required('token'), { message: 'The input "token" is required.' });
    });

    it('writes log commands', () => {
        const io = fakeIo();

        io.info('plain');
        io.notice('a\nb');
        io.warning('w');
        io.error('50%');
        io.mask('secret');

        assert.deepEqual(io.lines, [
            'plain',
            '::notice::a%0Ab',
            '::warning::w',
            '::error::50%25',
            '::add-mask::secret',
        ]);
    });

    it('writes multiline outputs with a delimiter', () => {
        const io = fakeIo();

        io.output('one', 'value');
        io.output('two', 'line 1\nline 2');

        assert.deepEqual(io.outputs, { one: 'value', two: 'line 1\nline 2' });
    });

    it('ends each summary part with a new line, as echo does', () => {
        const io = fakeIo();

        io.summary('# Title');
        io.summary('text\n');

        assert.equal(io.summaryText, '# Title\ntext\n\n');
    });

    it('fails when the runner did not set the file', () => {
        const io = fakeIo({}, { GITHUB_OUTPUT: '' });

        assert.throws(() => io.output('name', 'value'), { message: 'The runner did not set GITHUB_OUTPUT.' });
    });

    it('appends to the runner files by default', () => {
        const directory = mkdtempSync(join(tmpdir(), 'core-'));
        try {
            const file = join(directory, 'summary.md');
            const io = createIo({ env: { GITHUB_STEP_SUMMARY: file }, write: () => undefined });

            io.summary('one');
            io.summary('two');

            assert.equal(readFileSync(file, 'utf8'), 'one\ntwo\n');
        } finally {
            rmSync(directory, { recursive: true });
        }
    });

    it('writes to stdout by default', t => {
        const write = t.mock.method(process.stdout, 'write', () => true);

        createIo({ env: {} }).info('line');

        assert.deepEqual(write.mock.calls[0].arguments, ['line\n']);
    });

    it('reads the process environment by default', () => {
        assert.equal(createIo().env, process.env);
    });
});

describe('run', () => {
    it('returns 0 when the action succeeds', async () => {
        const io = fakeIo();

        assert.equal(await run(async () => io.info('done'), io), 0);
        assert.deepEqual(io.lines, ['done']);
    });

    it('returns 1 and logs an error when the action throws', async () => {
        const io = fakeIo();

        assert.equal(
            await run(async () => {
                throw new Error('broken');
            }, io),
            1,
        );
        assert.deepEqual(io.lines, ['::error::broken']);
    });

    it('returns the exit code of an ExitCodeError', async () => {
        const io = fakeIo();

        assert.equal(
            await run(async () => {
                throw new ExitCodeError('npm exited 2.', 2);
            }, io),
            2,
        );
        assert.deepEqual(io.lines, ['::error::npm exited 2.']);
        for (const code of [0, 256, -1, 1.5, Number.NaN]) {
            assert.equal(new ExitCodeError('x', code).exitCode, 1);
        }
        assert.equal(new ExitCodeError('x', 255).exitCode, 255);
    });

    it('logs a thrown value that is not an error', async () => {
        const io = fakeIo();

        assert.equal(
            await run(async () => {
                throw 'text';
            }, io),
            1,
        );
        assert.deepEqual(io.lines, ['::error::text']);
    });

    it('uses the process I/O by default', async t => {
        t.mock.method(process.stdout, 'write', () => true);

        assert.equal(await run(async () => undefined), 0);
    });
});

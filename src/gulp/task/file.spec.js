import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import gulp from 'gulp';

import { file } from './file.js';

function run(task) {
    return new Promise((resolve, reject) => {
        gulp.series(task)(error => (error ? reject(error) : resolve()));
    });
}

describe('file', () => {
    const cwd = process.cwd();
    let directory;

    before(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'perfective-build-'));
        process.chdir(directory);
    });

    after(() => {
        process.chdir(cwd);
        fs.rmSync(directory, { recursive: true, force: true });
    });

    describe('createFile', () => {
        it('returns a "createFile" task that writes the contents into the file', async () => {
            const createFile = file.createFile('./dist/notes.txt', 'Hello, World!\n');

            await run(createFile);

            assert.equal(createFile.name, 'createFile');
            assert.equal(fs.readFileSync('./dist/notes.txt', 'utf-8'), 'Hello, World!\n');
        });
    });

    describe('createJsonFile', () => {
        it('returns a task that writes the JSON value with a 2-space indent', async () => {
            const createJsonFile = file.createJsonFile('./dist/data.json', { name: 'package', list: [1] });

            await run(createJsonFile);

            assert.equal(createJsonFile.name, 'createFile');
            assert.equal(
                fs.readFileSync('./dist/data.json', 'utf-8'),
                '{\n  "name": "package",\n  "list": [\n    1\n  ]\n}',
            );
        });
    });
});

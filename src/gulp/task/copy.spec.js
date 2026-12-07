import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import gulp from 'gulp';

import { copyTask } from './copy.js';

function run(task) {
    return new Promise((resolve, reject) => {
        gulp.series(task)(error => (error ? reject(error) : resolve()));
    });
}

describe('copyTask', () => {
    const cwd = process.cwd();
    let directory;

    before(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'perfective-build-'));
        process.chdir(directory);
        fs.mkdirSync('./src/sub', { recursive: true });
        fs.writeFileSync('./src/index.js', 'export {};\n');
        fs.writeFileSync('./src/sub/index.js', 'export const a = 1;\n');
        fs.writeFileSync('./src/index.spec.js', '');
        fs.writeFileSync('./LICENSE', 'MIT\n');
    });

    after(() => {
        process.chdir(cwd);
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it('returns a "copy" task that copies the source files into the destination', async () => {
        const copy = copyTask(['./src/**/*.js', '!./src/**/*.spec.js'], './dist');

        await run(copy);

        assert.equal(copy.name, 'copy');
        assert.equal(fs.readFileSync('./dist/index.js', 'utf-8'), 'export {};\n');
        assert.equal(fs.readFileSync('./dist/sub/index.js', 'utf-8'), 'export const a = 1;\n');
        assert.equal(fs.existsSync('./dist/index.spec.js'), false);
    });

    it('copies a single source pattern', async () => {
        await run(copyTask('./LICENSE', './out'));

        assert.equal(fs.readFileSync('./out/LICENSE', 'utf-8'), 'MIT\n');
    });
});

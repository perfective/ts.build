import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { cleanTask } from './clean.js';

describe('cleanTask', () => {
    const cwd = process.cwd();
    let directory;

    before(() => {
        directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'perfective-build-')));
        process.chdir(directory);
    });

    after(() => {
        process.chdir(cwd);
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it('returns a "clean" task that deletes the files that match the patterns', async () => {
        fs.mkdirSync('./dist/sub', { recursive: true });
        fs.writeFileSync('./dist/sub/index.js', '');
        fs.writeFileSync('./keep.js', '');

        const clean = cleanTask(['./dist']);
        const deleted = await clean();

        assert.equal(clean.name, 'clean');
        assert.deepEqual(deleted, [path.join(directory, 'dist')]);
        assert.equal(fs.existsSync('./dist'), false);
        assert.equal(fs.existsSync('./keep.js'), true);
    });

    it('passes the options to the delete function', async () => {
        fs.mkdirSync('./dist', { recursive: true });

        const deleted = await cleanTask(['./dist'], { dryRun: true })();

        assert.deepEqual(deleted, [path.join(directory, 'dist')]);
        assert.equal(fs.existsSync('./dist'), true);
    });
});

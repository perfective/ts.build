import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import gulp from 'gulp';

import { asciidoctorTask } from './asciidoctor.js';

function run(task) {
    return new Promise((resolve, reject) => {
        gulp.series(task)(error => (error ? reject(error) : resolve()));
    });
}

describe('asciidoctorTask', () => {
    const cwd = process.cwd();
    let directory;

    before(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'perfective-build-'));
        process.chdir(directory);
        fs.mkdirSync('./src');
        fs.writeFileSync('./src/index.adoc', '= Default Title\n\nDefault content.\n');
        fs.writeFileSync('./src/guide.adoc', '= Guide Title\n\nGuide content.\n');
    });

    after(() => {
        process.chdir(cwd);
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it('returns a "documentation" task that converts ./src/index.adoc into ./dist/docs.html', async () => {
        const documentation = asciidoctorTask();

        await run(documentation);

        assert.equal(documentation.name, 'documentation');
        const html = fs.readFileSync('./dist/docs.html', 'utf-8');
        assert.match(html, /<h1>Default Title<\/h1>/u);
        assert.match(html, /Default content\./u);
    });

    it('uses the given source, output, and name', async () => {
        await run(asciidoctorTask({ source: './src/guide.adoc', output: './out', name: 'guide' }));

        const html = fs.readFileSync('./out/guide.html', 'utf-8');
        assert.match(html, /<h1>Guide Title<\/h1>/u);
        assert.equal(fs.existsSync('./out/docs.html'), false);
    });
});

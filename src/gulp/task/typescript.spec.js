import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

import gulp from 'gulp';

import { typescript } from './typescript.js';

function run(task) {
    return new Promise((resolve, reject) => {
        gulp.series(task)(error => (error ? reject(error) : resolve()));
    });
}

function files(directory) {
    return fs
        .readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => path.relative(directory, path.join(entry.parentPath, entry.name)))
        .sort();
}

function read(filepath) {
    return fs.readFileSync(filepath, 'utf-8');
}

const babelIndex = fileURLToPath(new URL('../../babel/index.js', import.meta.url));

describe('typescript', () => {
    const cwd = process.cwd();
    let directory;

    before(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'perfective-build-'));
        process.chdir(directory);
        fs.mkdirSync('./src/math', { recursive: true });
        fs.writeFileSync(
            './src/index.ts',
            ['/** The answer. */', 'export const answer: number = 42;', "export { sum } from './math/index';", ''].join(
                '\n',
            ),
        );
        fs.writeFileSync(
            './src/math/index.ts',
            ['export function sum(a: number, b: number): number {', '    return a + b;', '}', ''].join('\n'),
        );
        const compilerOptions = {
            target: 'es2022',
            strict: true,
            rootDir: './src',
            outDir: './dist',
            removeComments: true,
            skipLibCheck: true,
            types: [],
        };
        fs.writeFileSync('./tsconfig.build.json', JSON.stringify({ compilerOptions, include: ['src/**/*.ts'] }));
        fs.writeFileSync(
            './tsconfig.declaration.json',
            JSON.stringify({ compilerOptions: { ...compilerOptions, declaration: true }, include: ['src/**/*.ts'] }),
        );
        // The ESM and CJS builds send the TypeScript output through Babel, which reads this config.
        fs.writeFileSync(
            './babel.config.mjs',
            [
                `import { babelPluginImportExtension, babelPluginRequireExtension } from ${JSON.stringify(babelIndex)};`,
                '',
                'export default {',
                "    ignore: ['**/*.d.ts'],",
                "    plugins: [babelPluginImportExtension('js'), babelPluginRequireExtension],",
                '};',
                '',
            ].join('\n'),
        );
    });

    after(() => {
        process.chdir(cwd);
        fs.rmSync(directory, { recursive: true, force: true });
    });

    describe('esmBuild', () => {
        it('returns an "esmBuild" task that builds ES modules into ./dist', async () => {
            const esmBuild = typescript.esmBuild();

            await run(esmBuild);

            assert.equal(esmBuild.name, 'esmBuild');
            assert.deepEqual(files('./dist'), ['index.js', path.join('math', 'index.js')]);
            assert.equal(read('./dist/index.js'), 'export const answer = 42;\nexport { sum } from "./math/index.js";');
            assert.match(read('./dist/math/index.js'), /^export function sum\(a, b\) \{/u);
        });

        it('uses the given TypeScript config and output', async () => {
            await run(typescript.esmBuild({ config: './tsconfig.declaration.json', output: './out/esm' }));

            assert.deepEqual(files('./out/esm'), [
                'index.d.ts',
                'index.js',
                path.join('math', 'index.d.ts'),
                path.join('math', 'index.js'),
            ]);
        });
    });

    describe('cjsBuild', () => {
        it('returns a "cjsBuild" task that builds CommonJS modules with the ".cjs" extension', async () => {
            const cjsBuild = typescript.cjsBuild({ output: './out/cjs' });

            await run(cjsBuild);

            assert.equal(cjsBuild.name, 'cjsBuild');
            assert.deepEqual(files('./out/cjs'), ['index.cjs', path.join('math', 'index.cjs')]);
            assert.match(read('./out/cjs/index.cjs'), /^"use strict";/u);
            assert.match(read('./out/cjs/index.cjs'), /exports\.answer = 42;/u);
            assert.match(read('./out/cjs/index.cjs'), /require\("\.\/math\/index\.cjs"\)/u);
        });

        it('keeps the extension of the other files', async () => {
            await run(typescript.cjsBuild({ config: './tsconfig.declaration.json', output: './out/cjs-declaration' }));

            assert.deepEqual(files('./out/cjs-declaration'), [
                'index.cjs',
                'index.d.ts',
                path.join('math', 'index.cjs'),
                path.join('math', 'index.d.ts'),
            ]);
        });

        it('builds into ./dist by default', async () => {
            fs.rmSync('./dist', { recursive: true, force: true });

            await run(typescript.cjsBuild());

            assert.deepEqual(files('./dist'), ['index.cjs', path.join('math', 'index.cjs')]);
        });
    });

    describe('tsDeclarations', () => {
        it('returns a "tsDeclarations" task that writes only the declarations, with comments', async () => {
            const tsDeclarations = typescript.tsDeclarations({ output: './out/types' });

            await run(tsDeclarations);

            assert.equal(tsDeclarations.name, 'tsDeclarations');
            assert.deepEqual(files('./out/types'), ['index.d.ts', path.join('math', 'index.d.ts')]);
            assert.equal(
                read('./out/types/index.d.ts'),
                "/** The answer. */\nexport declare const answer: number;\nexport { sum } from './math/index';\n",
            );
        });

        it('writes into ./dist by default', async () => {
            fs.rmSync('./dist', { recursive: true, force: true });

            await run(typescript.tsDeclarations());

            assert.deepEqual(files('./dist'), ['index.d.ts', path.join('math', 'index.d.ts')]);
        });
    });

    describe('tsBuild', () => {
        it('returns a "tsBuild" task that emits the TypeScript config output without Babel', async () => {
            const tsBuild = typescript.tsBuild({ config: './tsconfig.declaration.json', output: './out/ts' });

            await run(tsBuild);

            assert.equal(tsBuild.name, 'tsBuild');
            assert.deepEqual(files('./out/ts'), [
                'index.d.ts',
                'index.js',
                path.join('math', 'index.d.ts'),
                path.join('math', 'index.js'),
            ]);
            assert.equal(read('./out/ts/index.js'), "export const answer = 42;\nexport { sum } from './math/index';\n");
        });

        it('builds into ./dist by default', async () => {
            fs.rmSync('./dist', { recursive: true, force: true });

            await run(typescript.tsBuild());

            assert.deepEqual(files('./dist'), ['index.js', path.join('math', 'index.js')]);
        });
    });
});

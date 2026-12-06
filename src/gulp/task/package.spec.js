import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { finished } from 'node:stream/promises';
import { after, before, beforeEach, describe, it } from 'node:test';

import gulp from 'gulp';

import { packageJson, packageJsonTask, subPackageJsonTask } from './package.js';

function run(task) {
    return new Promise((resolve, reject) => {
        gulp.series(task)(error => (error ? reject(error) : resolve()));
    });
}

// The "packageJson" task is an async function that resolves with a stream.
// Gulp completes such a task when the promise resolves, before the stream writes the file.
async function runPackageJson(task) {
    await finished(await task(), { readable: false });
}

function readJson(filepath) {
    return JSON.parse(fs.readFileSync(filepath, 'utf-8'));
}

function createSubPackages(output, names) {
    for (const name of names) {
        fs.mkdirSync(`${output}/${name}`, { recursive: true });
        fs.writeFileSync(`${output}/${name}/index.js`, '');
    }
}

describe('packageJson', () => {
    const cwd = process.cwd();
    let directory;

    before(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'perfective-build-'));
        process.chdir(directory);
    });

    beforeEach(() => {
        fs.rmSync('./dist', { recursive: true, force: true });
        fs.rmSync('./out', { recursive: true, force: true });
        fs.writeFileSync(
            './package.json',
            JSON.stringify({
                name: '@scope/package',
                version: '1.2.3',
                type: 'module',
                scripts: { build: 'gulp' },
                dependencies: { gulp: '^5.0.1' },
                devDependencies: { typescript: '~6.0.3' },
            }),
        );
    });

    after(() => {
        process.chdir(cwd);
        fs.rmSync(directory, { recursive: true, force: true });
    });

    it('groups the package.json tasks', () => {
        assert.deepEqual(packageJson, {
            packageJson: packageJsonTask,
            subPackageJson: subPackageJsonTask,
        });
    });

    describe('subPackageJson', () => {
        it('returns a "subPackageJson" task that writes a package.json for each ./dist/*/index.js', async () => {
            createSubPackages('./dist', ['alpha', 'beta']);
            fs.mkdirSync('./dist/no-index');

            const subPackageJson = subPackageJsonTask('@scope/package');
            await run(subPackageJson);

            assert.equal(subPackageJson.name, 'subPackageJson');
            for (const name of ['alpha', 'beta']) {
                assert.deepEqual(readJson(`./dist/${name}/package.json`), {
                    name: `@scope/package/${name}`,
                    main: './index.cjs',
                    module: './index.js',
                    types: './index.d.ts',
                    exports: {
                        '.': {
                            types: './index.d.ts',
                            import: './index.js',
                            require: './index.cjs',
                        },
                    },
                    sideEffects: false,
                });
            }
            assert.equal(fs.existsSync('./dist/no-index/package.json'), false);
        });

        it('uses the given output and entry points, and keeps the other options', async () => {
            createSubPackages('./out', ['alpha']);

            await run(
                subPackageJsonTask('@scope/package', {
                    output: './out',
                    type: 'module',
                    main: './index.js',
                    types: undefined,
                }),
            );

            assert.deepEqual(readJson('./out/alpha/package.json'), {
                name: '@scope/package/alpha',
                type: 'module',
                main: './index.js',
                module: './index.js',
                exports: {
                    '.': {
                        import: './index.js',
                        require: './index.js',
                    },
                },
                sideEffects: false,
            });
        });
    });

    describe('packageJson', () => {
        it('returns a "packageJson" task that writes the package.json with the sub-path exports', async () => {
            createSubPackages('./dist', ['beta', 'alpha']);
            await run(subPackageJsonTask('@scope/package'));

            const task = packageJsonTask();
            await runPackageJson(task);

            assert.equal(task.name, 'packageJson');
            assert.deepEqual(readJson('./dist/package.json'), {
                name: '@scope/package',
                version: '1.2.3',
                type: 'module',
                scripts: {},
                dependencies: { gulp: '^5.0.1' },
                main: './index.cjs',
                module: './index.js',
                types: './index.d.ts',
                exports: {
                    '.': {
                        types: './index.d.ts',
                        import: './index.js',
                        require: './index.cjs',
                    },
                    './alpha': {
                        types: './alpha/index.d.ts',
                        import: './alpha/index.js',
                        require: './alpha/index.cjs',
                    },
                    './beta': {
                        types: './beta/index.d.ts',
                        import: './beta/index.js',
                        require: './beta/index.cjs',
                    },
                },
            });
        });

        it('sorts the sub-path exports by name', async () => {
            createSubPackages('./dist', ['gamma', 'alpha', 'beta', 'Zeta']);
            await run(subPackageJsonTask('@scope/package'));

            await runPackageJson(packageJsonTask());

            assert.deepEqual(Object.keys(readJson('./dist/package.json').exports), [
                '.',
                './Zeta',
                './alpha',
                './beta',
                './gamma',
            ]);
        });

        it('keeps the exports of the source package.json first, in their order', async () => {
            // gulp-json-editor merges the exports into the source package.json, so its keys keep their position.
            // Only the sub-path exports that the source package.json does not have are sorted.
            const source = readJson('./package.json');
            fs.writeFileSync(
                './package.json',
                JSON.stringify({ ...source, exports: { './z': './z.js', './b': './b.js' } }),
            );
            createSubPackages('./dist', ['z', 'b', 'a']);
            await run(subPackageJsonTask('@scope/package'));

            await runPackageJson(packageJsonTask());

            assert.deepEqual(Object.keys(readJson('./dist/package.json').exports), ['./z', './b', '.', './a']);
        });

        it('writes the root exports when there are no sub-packages', async () => {
            fs.mkdirSync('./dist');

            await runPackageJson(packageJsonTask(undefined, null, null));

            assert.deepEqual(readJson('./dist/package.json').exports, {
                '.': {
                    types: './index.d.ts',
                    import: './index.js',
                    require: './index.cjs',
                },
            });
        });

        it('replaces the first "index" of each entry point with the sub-package index', async () => {
            createSubPackages('./out', ['alpha']);
            await run(subPackageJsonTask('@scope/package', { output: './out' }));

            await runPackageJson(
                packageJsonTask({
                    output: './out',
                    main: 'index.cjs',
                    module: './esm/index.js',
                    types: './types/index.d.ts',
                }),
            );

            assert.deepEqual(readJson('./out/package.json').exports['./alpha'], {
                types: './types/./alpha/index.d.ts',
                import: './esm/./alpha/index.js',
                require: './alpha/index.cjs',
            });
        });

        it('omits the sub-path conditions of the undefined entry points', async () => {
            createSubPackages('./dist', ['alpha']);
            await run(subPackageJsonTask('@scope/package'));

            await runPackageJson(packageJsonTask({ main: undefined, module: undefined, types: undefined }));

            const json = readJson('./dist/package.json');
            assert.equal(json.main, undefined);
            assert.equal(json.module, undefined);
            assert.equal(json.types, undefined);
            assert.deepEqual(json.exports, {
                '.': {},
                './alpha': {},
            });
        });

        it('applies the overrides and adds the manual exports', async () => {
            createSubPackages('./dist', ['alpha']);
            await run(subPackageJsonTask('@scope/package'));

            await runPackageJson(
                packageJsonTask(
                    { main: './index.js', types: undefined },
                    { version: '2.0.0', sideEffects: false },
                    {
                        './alpha': { default: './alpha/index.js' },
                        './tsconfig.json': { default: './tsconfig.json' },
                    },
                ),
            );

            const json = readJson('./dist/package.json');
            assert.equal(json.version, '2.0.0');
            assert.equal(json.sideEffects, false);
            assert.deepEqual(json.exports, {
                '.': {
                    import: './index.js',
                    require: './index.js',
                },
                './alpha': { default: './alpha/index.js' },
                './tsconfig.json': { default: './tsconfig.json' },
            });
        });
    });
});

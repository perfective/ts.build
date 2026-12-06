import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
    buildFixture,
    evaluate,
    files,
    hasOnlyMissingExtensionErrors,
    importModule,
    importSpecifiers,
    readJson,
    requiredFiles,
    requireModule,
    requireSpecifiers,
    settle,
    specifiersWithoutExtension,
    typeCheck,
} from './fixture.js';

const esmDirectoryImportTodo =
    'The ESM build turns a directory import ("../math") into "../math.js" on a clean build (refer to ROADMAP.adoc)';
const cjsDirectoryImportTodo =
    'The CommonJS build turns a directory import ("../math") into "../math.cjs" (refer to ROADMAP.adoc)';
const dynamicImportTodo = 'The ESM build keeps a dynamic import ("./sum") without an extension (refer to ROADMAP.adoc)';
const declarationExtensionTodo =
    'The declarations keep relative imports without an extension, which "nodenext" rejects (refer to ROADMAP.adoc)';
// The "export * from './case'" of the declarations does not resolve, so "lower" is not exported.
const missingExportStar = /error TS2305: Module '"@fixture\/dual\/text"' has no exported member 'lower'\./u;

// A dual ESM and CommonJS package, built like @perfective/common.
describe('a dual package build', () => {
    let fixture;

    before(async () => {
        fixture = await buildFixture('dual');
    });

    after(() => {
        fixture?.cleanup();
    });

    describe('output', () => {
        it('emits ESM, CommonJS, and declarations for each source file, without the spec files', () => {
            assert.deepEqual(files(fixture.dist), [
                'LICENSE',
                'README.md',
                'docs.html',
                'imports/index.cjs',
                'imports/index.d.ts',
                'imports/index.js',
                'imports/package.json',
                'imports/sum.cjs',
                'imports/sum.d.ts',
                'imports/sum.js',
                'index.cjs',
                'index.d.ts',
                'index.js',
                'math/index.cjs',
                'math/index.d.ts',
                'math/index.js',
                'math/operation.cjs',
                'math/operation.d.ts',
                'math/operation.js',
                'math/package.json',
                'math/product/twice.cjs',
                'math/product/twice.d.ts',
                'math/product/twice.js',
                'math/sum.cjs',
                'math/sum.d.ts',
                'math/sum.js',
                'nested/index.cjs',
                'nested/index.d.ts',
                'nested/index.js',
                'nested/package.json',
                'package.json',
                'text/case.cjs',
                'text/case.d.ts',
                'text/case.js',
                'text/format/label.cjs',
                'text/format/label.d.ts',
                'text/format/label.js',
                'text/greet.cjs',
                'text/greet.d.ts',
                'text/greet.js',
                'text/index.cjs',
                'text/index.d.ts',
                'text/index.js',
                'text/package.json',
            ]);
        });

        it('adds the extension to each relative file import, and keeps the package imports', () => {
            const expected = {
                // A side-effect import ('./sum'), an import with the extension ('./sum.js'),
                // and a dynamic import ('./sum').
                // The ESM build keeps the dynamic import without an extension (refer to ROADMAP.adoc),
                // and the CommonJS build keeps the ".js" extension, so its require loads the ES module.
                'imports/index': [
                    ['./sum', './sum.js', './sum.js'],
                    ['./sum.cjs', './sum.cjs', './sum.js'],
                ],
                'imports/sum': [[], []],
                'index': [
                    ['./math/sum.js', './text/greet.js', './text/index.js'],
                    ['./math/sum.cjs', './text/greet.cjs', './text/index.cjs'],
                ],
                // The build removes the re-export of the module with only types.
                'math/index': [
                    ['./product/twice.js', './sum.js'],
                    ['./product/twice.cjs', './sum.cjs'],
                ],
                'math/operation': [[], []],
                'math/product/twice': [['../sum.js'], ['../sum.cjs']],
                'text/format/label': [['../../math/sum.js'], ['../../math/sum.cjs']],
                'text/greet': [['@fixture/vendor'], ['@fixture/vendor']],
                'text/index': [
                    ['./case.js', './format/label.js', './greet.js'],
                    ['./case.cjs', './format/label.cjs', './greet.cjs'],
                ],
            };

            for (const [module, [esm, cjs]] of Object.entries(expected)) {
                const js = fs.readFileSync(path.join(fixture.dist, `${module}.js`), 'utf-8');
                const cjsCode = fs.readFileSync(path.join(fixture.dist, `${module}.cjs`), 'utf-8');

                assert.deepEqual(importSpecifiers(js), esm, `${module}.js`);
                assert.deepEqual(requireSpecifiers(cjsCode), cjs, `${module}.cjs`);
            }
        });

        it('adds the extension of the module system to each relative import of each module', () => {
            assert.deepEqual(specifiersWithoutExtension(fixture.dist), []);
        });

        it('keeps the documentation comments in the declarations', () => {
            const declaration = fs.readFileSync(path.join(fixture.dist, 'math/sum.d.ts'), 'utf-8');

            assert.match(
                declaration,
                /\/\*\*\n \* Returns the sum of two numbers\.\n \*\/\nexport declare function sum/u,
            );
        });

        it('removes the comments from the JavaScript output', () => {
            assert.doesNotMatch(fs.readFileSync(path.join(fixture.dist, 'math/sum.js'), 'utf-8'), /Returns the sum/u);
            assert.doesNotMatch(fs.readFileSync(path.join(fixture.dist, 'math/sum.cjs'), 'utf-8'), /Returns the sum/u);
        });

        it('converts the documentation', () => {
            assert.match(fs.readFileSync(path.join(fixture.dist, 'docs.html'), 'utf-8'), /<h1>Dual Fixture<\/h1>/u);
        });
    });

    describe('package.json', () => {
        it('exports the root and each sub-package, sorted by name', () => {
            const json = readJson(path.join(fixture.dist, 'package.json'));

            assert.deepEqual(json, {
                name: '@fixture/dual',
                version: '1.0.0',
                description: 'A dual ESM and CommonJS package, built like @perfective/common',
                license: 'MIT',
                type: 'module',
                sideEffects: false,
                scripts: {},
                main: './index.cjs',
                module: './index.js',
                types: './index.d.ts',
                exports: {
                    '.': { types: './index.d.ts', import: './index.js', require: './index.cjs' },
                    './imports': {
                        types: './imports/index.d.ts',
                        import: './imports/index.js',
                        require: './imports/index.cjs',
                    },
                    './math': { types: './math/index.d.ts', import: './math/index.js', require: './math/index.cjs' },
                    './nested': {
                        types: './nested/index.d.ts',
                        import: './nested/index.js',
                        require: './nested/index.cjs',
                    },
                    './text': { types: './text/index.d.ts', import: './text/index.js', require: './text/index.cjs' },
                },
            });
            assert.deepEqual(Object.keys(json.exports), ['.', './imports', './math', './nested', './text']);
            assert.deepEqual(Object.keys(json.exports['.']), ['types', 'import', 'require']);
        });

        it('writes a package.json for each sub-package', () => {
            assert.deepEqual(readJson(path.join(fixture.dist, 'math/package.json')), {
                name: '@fixture/dual/math',
                type: 'module',
                main: './index.cjs',
                module: './index.js',
                types: './index.d.ts',
                exports: {
                    '.': { types: './index.d.ts', import: './index.js', require: './index.cjs' },
                },
                sideEffects: false,
            });
        });
    });

    describe('runtime', () => {
        it('imports the ES modules of the root', async () => {
            assert.deepEqual(
                await importModule(
                    fixture.consumer,
                    '@fixture/dual',
                    '[module.answer, module.greeting, module.sum(1, 2), module.text.shout("a")]',
                ),
                { file: 'index.js', value: [42, 'Hello, World!', 3, 'A'] },
            );
        });

        it('requires the CommonJS modules of the root', async () => {
            assert.deepEqual(
                await requireModule(
                    fixture.consumer,
                    '@fixture/dual',
                    '[module.answer, module.greeting, module.sum(1, 2), module.text.shout("a")]',
                ),
                { file: 'index.cjs', value: [42, 'Hello, World!', 3, 'A'] },
            );
        });

        it('imports and requires a sub-package', async () => {
            assert.deepEqual(await importModule(fixture.consumer, '@fixture/dual/math', 'module.sum(2, 3)'), {
                file: 'math/index.js',
                value: 5,
            });
            assert.deepEqual(await requireModule(fixture.consumer, '@fixture/dual/math', 'module.sum(2, 3)'), {
                file: 'math/index.cjs',
                value: 5,
            });
        });

        it('requires only the CommonJS files', async () => {
            assert.deepEqual(await requiredFiles(fixture.consumer, '@fixture/dual'), [
                'index.cjs',
                'math/sum.cjs',
                'text/case.cjs',
                'text/format/label.cjs',
                'text/greet.cjs',
                'text/index.cjs',
            ]);
            assert.deepEqual(await requiredFiles(fixture.consumer, '@fixture/dual/math'), [
                'math/index.cjs',
                'math/product/twice.cjs',
                'math/sum.cjs',
            ]);
        });

        it('loads a side-effect import and an import with the ".js" extension', async () => {
            assert.deepEqual(await importModule(fixture.consumer, '@fixture/dual/imports', 'module.add(1, 2)'), {
                file: 'imports/index.js',
                value: 3,
            });
            assert.deepEqual(await requireModule(fixture.consumer, '@fixture/dual/imports', 'module.add(1, 2)'), {
                file: 'imports/index.cjs',
                value: 3,
            });
        });

        it('requires the ES module of an import that has the ".js" extension', async () => {
            // The CommonJS build keeps "./sum.js", and Node.js loads that ES module with require(esm).
            assert.deepEqual(await requiredFiles(fixture.consumer, '@fixture/dual/imports'), [
                'imports/index.cjs',
                'imports/sum.cjs',
                'imports/sum.js',
            ]);
        });

        it('imports a module with a dynamic import', async t => {
            const esm = await settle(
                importModule(fixture.consumer, '@fixture/dual/imports', 'await module.lazySum(1, 2)'),
            );

            // Delete this branch when the ESM build adds the extension to the dynamic imports.
            if (
                /ERR_MODULE_NOT_FOUND/u.test(esm.error?.stderr)
                && /Cannot find module '[^']*\/dist\/imports\/sum' /u.test(esm.error?.stderr)
            ) {
                t.todo(dynamicImportTodo);
                return;
            }
            assert.deepEqual(esm, { value: { file: 'imports/index.js', value: 3 } });
        });

        it('requires a module with a dynamic import', async () => {
            assert.equal(
                await evaluate(
                    fixture.consumer,
                    'commonjs',
                    "require('@fixture/dual/imports').lazySum(1, 2).then(value => console.log(JSON.stringify(value)));",
                ),
                3,
            );
        });

        it('imports a default export through a named re-export', async () => {
            assert.deepEqual(await importModule(fixture.consumer, '@fixture/dual/text', 'module.greet("ESM")'), {
                file: 'text/index.js',
                value: 'Hello, ESM!',
            });
            assert.deepEqual(await requireModule(fixture.consumer, '@fixture/dual/text', 'module.greet("CJS")'), {
                file: 'text/index.cjs',
                value: 'Hello, CJS!',
            });
        });

        it('re-exports all the exports of a module, and no type-only exports', async () => {
            for (const load of [importModule, requireModule]) {
                assert.deepEqual(
                    (
                        await load(
                            fixture.consumer,
                            '@fixture/dual/text',
                            '[Object.keys(module).sort(), module.lower("A")]',
                        )
                    ).value,
                    [['greet', 'label', 'lower', 'shout'], 'a'],
                );
                assert.deepEqual(
                    (await load(fixture.consumer, '@fixture/dual/math', 'Object.keys(module).sort()')).value,
                    ['sum', 'twice'],
                );
            }
        });

        it('loads the modules that import through parent paths', async () => {
            for (const load of [importModule, requireModule]) {
                assert.deepEqual(
                    (await load(fixture.consumer, '@fixture/dual', 'module.text.label("count", 1)')).value,
                    'count: 2',
                );
                assert.deepEqual((await load(fixture.consumer, '@fixture/dual/math', 'module.twice(2)')).value, 4);
                assert.deepEqual(
                    (await load(fixture.consumer, '@fixture/dual/text', 'module.label("count", 1)')).value,
                    'count: 2',
                );
            }
        });

        it('does not export the internal modules', async () => {
            await assert.rejects(
                importModule(fixture.consumer, '@fixture/dual/math/sum'),
                /ERR_PACKAGE_PATH_NOT_EXPORTED/u,
            );
        });

        it('imports a sub-package with a directory import', async t => {
            const esm = await settle(importModule(fixture.consumer, '@fixture/dual/nested', 'module.sum(1, 1)'));

            // Delete this branch when the ESM build resolves the directory imports.
            if (/Cannot find module '[^']*\/dist\/math\.js'/u.test(esm.error?.stderr)) {
                t.todo(esmDirectoryImportTodo);
                return;
            }
            assert.deepEqual(esm, { value: { file: 'nested/index.js', value: 2 } });
        });

        it('requires a sub-package with a directory import', async t => {
            const cjs = await settle(requireModule(fixture.consumer, '@fixture/dual/nested', 'module.sum(1, 1)'));

            // Delete this branch when the CommonJS build resolves the directory imports.
            if (/Cannot find module '\.\.\/math\.cjs'/u.test(cjs.error?.stderr)) {
                t.todo(cjsDirectoryImportTodo);
                return;
            }
            assert.deepEqual(cjs, { value: { file: 'nested/index.cjs', value: 2 } });
        });
    });

    describe('types', () => {
        const source = [
            "import { answer, greeting, sum, text } from '@fixture/dual';",
            "import { add as importsAdd, lazySum } from '@fixture/dual/imports';",
            "import { Operation, sum as mathSum, twice } from '@fixture/dual/math';",
            "import { sum as nestedSum } from '@fixture/dual/nested';",
            "import { greet, label, lower, shout } from '@fixture/dual/text';",
            '',
            'export const add: Operation = mathSum;',
            'export const total: number = answer + sum(1, 2) + add(3, 4) + twice(5) + nestedSum(6, 7) + importsAdd(8, 9);',
            'export const lazy: Promise<number> = lazySum(1, 2);',
            'export const words: string[] = [',
            '    greeting,',
            '    greet("TypeScript"),',
            '    label("count", 1),',
            '    lower("A"),',
            '    shout("a"),',
            '    text.shout("b"),',
            '];',
            '',
        ].join('\n');

        it('type-checks a consumer with the "bundler" module resolution', async () => {
            assert.equal(
                await typeCheck(fixture.consumer, source, { module: 'esnext', moduleResolution: 'bundler' }),
                '',
            );
        });

        it('type-checks an ES module consumer with the "nodenext" module resolution', async t => {
            const diagnostics = await typeCheck(fixture.consumer, source, {
                module: 'nodenext',
                moduleResolution: 'nodenext',
            });

            // Delete this branch when the declarations have the extensions.
            if (hasOnlyMissingExtensionErrors(diagnostics, [missingExportStar])) {
                t.todo(declarationExtensionTodo);
                return;
            }
            assert.equal(diagnostics, '');
        });

        it('type-checks a CommonJS consumer with the "nodenext" module resolution', async t => {
            const diagnostics = await typeCheck(
                fixture.consumer,
                source,
                { module: 'nodenext', moduleResolution: 'nodenext' },
                'cts',
            );

            // Delete this branch when the declarations have the extensions.
            if (hasOnlyMissingExtensionErrors(diagnostics, [missingExportStar])) {
                t.todo(declarationExtensionTodo);
                return;
            }
            assert.equal(diagnostics, '');
        });
    });
});

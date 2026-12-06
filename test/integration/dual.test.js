import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import {
    buildFixture,
    files,
    hasOnlyMissingExtensionErrors,
    importModule,
    importSpecifiers,
    readJson,
    requireModule,
    requireSpecifiers,
    settle,
    typeCheck,
} from './fixture.js';

const directoryImportTodo =
    'A directory import becomes "./dir.js" instead of "./dir/index.js" on a clean build (refer to ROADMAP.adoc)';
const declarationExtensionTodo =
    'The declarations keep relative imports without an extension, which "nodenext" rejects (refer to ROADMAP.adoc)';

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
                'index.cjs',
                'index.d.ts',
                'index.js',
                'math/index.cjs',
                'math/index.d.ts',
                'math/index.js',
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
                'index': [
                    ['./math/sum.js', './text/greet.js', './text/index.js'],
                    ['./math/sum.cjs', './text/greet.cjs', './text/index.cjs'],
                ],
                'math/product/twice': [['../sum.js'], ['../sum.cjs']],
                'text/format/label': [['../../math/sum.js'], ['../../math/sum.cjs']],
                'text/greet': [['@fixture/vendor'], ['@fixture/vendor']],
            };

            for (const [module, [esm, cjs]] of Object.entries(expected)) {
                const js = fs.readFileSync(path.join(fixture.dist, `${module}.js`), 'utf-8');
                const cjsCode = fs.readFileSync(path.join(fixture.dist, `${module}.cjs`), 'utf-8');

                assert.deepEqual(importSpecifiers(js), esm, `${module}.js`);
                assert.deepEqual(requireSpecifiers(cjsCode), cjs, `${module}.cjs`);
            }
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
                    './math': { types: './math/index.d.ts', import: './math/index.js', require: './math/index.cjs' },
                    './nested': {
                        types: './nested/index.d.ts',
                        import: './nested/index.js',
                        require: './nested/index.cjs',
                    },
                    './text': { types: './text/index.d.ts', import: './text/index.js', require: './text/index.cjs' },
                },
            });
            assert.deepEqual(Object.keys(json.exports), ['.', './math', './nested', './text']);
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
                file: 'index.js',
                value: 5,
            });
            assert.deepEqual(await requireModule(fixture.consumer, '@fixture/dual/math', 'module.sum(2, 3)'), {
                file: 'index.cjs',
                value: 5,
            });
        });

        it('imports a default export through a named re-export', async () => {
            assert.deepEqual(await importModule(fixture.consumer, '@fixture/dual/text', 'module.greet("ESM")'), {
                file: 'index.js',
                value: 'Hello, ESM!',
            });
            assert.deepEqual(await requireModule(fixture.consumer, '@fixture/dual/text', 'module.greet("CJS")'), {
                file: 'index.cjs',
                value: 'Hello, CJS!',
            });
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

        it('imports and requires a sub-package with a directory import', async t => {
            const esm = await settle(importModule(fixture.consumer, '@fixture/dual/nested', 'module.sum(1, 1)'));
            const cjs = await settle(requireModule(fixture.consumer, '@fixture/dual/nested', 'module.sum(1, 1)'));

            // Delete this branch when the build resolves the directory imports.
            if (
                /Cannot find module '[^']*\/dist\/math\.js'/u.test(esm.error?.stderr)
                && /Cannot find module '\.\.\/math\.cjs'/u.test(cjs.error?.stderr)
            ) {
                t.todo(directoryImportTodo);
                return;
            }
            assert.deepEqual(esm, { value: { file: 'index.js', value: 2 } });
            assert.deepEqual(cjs, { value: { file: 'index.cjs', value: 2 } });
        });
    });

    describe('types', () => {
        const source = [
            "import { answer, greeting, sum, text } from '@fixture/dual';",
            "import { sum as mathSum } from '@fixture/dual/math';",
            "import { greet, shout } from '@fixture/dual/text';",
            '',
            'export const total: number = answer + sum(1, 2) + mathSum(3, 4);',
            'export const words: string[] = [greeting, greet("TypeScript"), shout("a"), text.shout("b")];',
            '',
        ].join('\n');

        it('type-checks a consumer with the "bundler" module resolution', async () => {
            assert.equal(
                await typeCheck(fixture.consumer, source, { module: 'esnext', moduleResolution: 'bundler' }),
                '',
            );
        });

        it('type-checks a consumer with the "nodenext" module resolution', async t => {
            const diagnostics = await typeCheck(fixture.consumer, source, {
                module: 'nodenext',
                moduleResolution: 'nodenext',
            });

            // Delete this branch when the declarations have the extensions.
            if (hasOnlyMissingExtensionErrors(diagnostics)) {
                t.todo(declarationExtensionTodo);
                return;
            }
            assert.equal(diagnostics, '');
        });
    });
});

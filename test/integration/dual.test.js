import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import {
    buildFixture,
    commonJsSpecifiers,
    evaluate,
    files,
    importModule,
    importSpecifiers,
    installedFile,
    readJson,
    requiredFiles,
    requireModule,
    settle,
    snapshot,
    specifiersWithoutExtension,
    staleFiles,
    typeCheck,
} from './fixture.js';

const esmDirectoryImportTodo =
    'The ESM build turns a directory import ("../math") into "../math.js" on a clean build (refer to ROADMAP.adoc)';
const cjsDirectoryImportTodo =
    'The CommonJS build turns a directory import ("../math") into "../math.cjs" (refer to ROADMAP.adoc)';
const dynamicImportTodo = 'The ESM build keeps a dynamic import ("./sum") without an extension (refer to ROADMAP.adoc)';
const bareParentImportTodo =
    'The build keeps a bare parent import (".."), and the ESM loader does not import a directory (refer to ROADMAP.adoc)';
const extendedRequireTodo =
    'The CommonJS build keeps "./sum.js", and its require loads the ES module (refer to ROADMAP.adoc)';
const commonJsDeclarationsTodo =
    'A CommonJS consumer reads the ESM declarations of the "require" condition (refer to ROADMAP.adoc)';
const declarationExtensionTodo =
    'The declarations keep relative imports without an extension, which "nodenext" rejects (refer to ROADMAP.adoc)';
// The "export * from './case'" of the declarations does not resolve, so "lower" is not exported.
const missingExportStar = /error TS2305: Module '"@fixture\/dual\/text"' has no exported member 'lower'\./u;
// The ESM declarations of the "parent" sub-package keep the bare parent import ("..") that "nodenext" does not resolve.
// TypeScript can print the path with the separator of the platform.
const unresolvedParent =
    /node_modules[\\/]@fixture[\\/]dual[\\/]parent[\\/]index\.d\.ts\(\d+,\d+\): error TS2307: Cannot find module '\.\.' or its corresponding type declarations\./u;
const bareParentDeclarationTodo =
    'The declarations keep a bare parent import (".."), which "node16" and "nodenext" do not resolve (refer to ROADMAP.adoc)';
// The known limitations of the declarations that a "nodenext" consumer reports, and their "todo" messages.
const declarationLimitations = [
    [/error TS283[45]:/u, declarationExtensionTodo],
    [unresolvedParent, bareParentDeclarationTodo],
];

// Returns the "todo" messages of the known limitations in the diagnostics,
// or no messages when the diagnostics have another error.
// The unresolved "export *" is a consequence of the missing extensions, not a limitation of its own.
function knownLimitations(diagnostics, limitations) {
    const lines = diagnostics.split(/\r?\n/u).filter(line => line.trim() !== '');
    const known = lines.every(
        line => missingExportStar.test(line) || limitations.some(([pattern]) => pattern.test(line)),
    );
    return known
        ? limitations.filter(([pattern]) => lines.some(line => pattern.test(line))).map(([, todo]) => todo)
        : [];
}

// The CommonJS declarations (".d.cts") for the "require" condition fix a known limitation (refer to ROADMAP.adoc).
// The build must write them for each module or for none.
function hasCommonJsDeclarations(output) {
    return output.some(file => file.endsWith('.d.cts'));
}

// The conditions of an entry point: the current conditions,
// or the "import" and "require" conditions with their own declarations.
function entryConditions(base, commonJsDeclarations) {
    if (commonJsDeclarations) {
        return {
            import: { types: `${base}.d.ts`, default: `${base}.js` },
            require: { types: `${base}.d.cts`, default: `${base}.cjs` },
        };
    }
    return { types: `${base}.d.ts`, import: `${base}.js`, require: `${base}.cjs` };
}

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
            const output = [
                'LICENSE',
                'README.md',
                'docs.html',
                'imports/index.cjs',
                'imports/index.d.ts',
                'imports/index.js',
                'imports/package.json',
                'imports/register.cjs',
                'imports/register.d.ts',
                'imports/register.js',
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
                'parent/index.cjs',
                'parent/index.d.ts',
                'parent/index.js',
                'parent/package.json',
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
            ];
            const commonJsDeclarations = hasCommonJsDeclarations(files(fixture.dist))
                ? output.filter(file => file.endsWith('.d.ts')).map(file => file.replace(/\.d\.ts$/u, '.d.cts'))
                : [];

            assert.deepEqual(files(fixture.dist), [...output, ...commonJsDeclarations].sort());
        });

        it('adds the extension to each relative file import, and keeps the package imports', t => {
            // The correct specifiers of each module: the ESM imports,
            // and the CommonJS requires and dynamic imports (a dynamic import can stay native or become a require).
            const expected = {
                // A side-effect import ('./register'), an import with the extension ('./sum.js'),
                // and a dynamic import ('./sum').
                'imports/index': [
                    ['./register.js', './sum.js', './sum.js'],
                    ['./register.cjs', './sum.cjs', './sum.cjs'],
                ],
                'imports/register': [[], []],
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
                'math/sum': [[], []],
                'nested/index': [['../math/index.js'], ['../math/index.cjs']],
                'parent/index': [['../index.js'], ['../index.cjs']],
                'text/case': [[], []],
                'text/format/label': [['../../math/sum.js'], ['../../math/sum.cjs']],
                'text/greet': [['@fixture/vendor'], ['@fixture/vendor']],
                'text/index': [
                    ['./case.js', './format/label.js', './greet.js'],
                    ['./case.cjs', './format/label.cjs', './greet.cjs'],
                ],
            };
            // The current output of the known limitations (refer to ROADMAP.adoc).
            // Delete an entry when the build gives the correct specifiers.
            const limitations = {
                'imports/index.js': ['./register.js', './sum', './sum.js'],
                'imports/index.cjs': ['./register.cjs', './sum.cjs', './sum.js'],
                'nested/index.js': ['../math.js'],
                'nested/index.cjs': ['../math.cjs'],
                'parent/index.js': ['..'],
                'parent/index.cjs': ['..'],
            };
            const modules = files(fixture.dist)
                .filter(file => file.endsWith('.js'))
                .map(file => file.slice(0, -'.js'.length));

            // Each module needs an entry.
            assert.deepEqual(Object.keys(expected).sort(), modules);
            const known = [];
            for (const [module, [esm, cjs]] of Object.entries(expected)) {
                for (const [file, specifiers, correct] of [
                    [`${module}.js`, importSpecifiers, esm],
                    [`${module}.cjs`, commonJsSpecifiers, cjs],
                ]) {
                    const actual = specifiers(fs.readFileSync(path.join(fixture.dist, file), 'utf-8'));
                    if (!isDeepStrictEqual(actual, correct)) {
                        assert.deepEqual(actual, limitations[file] ?? correct, file);
                        known.push(file);
                    }
                }
            }
            // Delete this branch when the build fixes the known limitations.
            if (known.length > 0) {
                t.todo(`The known limitations remain in ${known.join(', ')} (refer to ROADMAP.adoc)`);
            }
        });

        it('adds the extension of the module system to each relative import of each module', t => {
            // The current output of the known limitations (refer to ROADMAP.adoc).
            const limitations = ['imports/index.cjs: ./sum.js', 'parent/index.cjs: ..', 'parent/index.js: ..'];
            const missing = specifiersWithoutExtension(fixture.dist);

            assert.deepEqual(
                missing.filter(specifier => !limitations.includes(specifier)),
                [],
            );
            // Delete this branch when the build fixes the known limitations.
            if (missing.length > 0) {
                t.todo(`The known limitations remain in ${missing.join(', ')} (refer to ROADMAP.adoc)`);
            }
        });

        it('writes the same output in a second build in the same directory', () => {
            // Asciidoctor writes the time of the build into the footer of the documentation.
            const withoutBuildTime = output =>
                Object.fromEntries(
                    Object.entries(output).map(([file, content]) => [
                        file,
                        content.replace(/Last updated [^\n<]*/u, 'Last updated'),
                    ]),
                );

            assert.deepEqual(withoutBuildTime(snapshot(fixture.dist)), withoutBuildTime(fixture.firstBuild));
        });

        it('removes the output of an earlier build', () => {
            assert.deepEqual(
                staleFiles.filter(file => file.startsWith('dist/') && fs.existsSync(path.join(fixture.project, file))),
                [],
            );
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

        it('copies the license and the readme without a change', () => {
            for (const file of ['LICENSE', 'README.md']) {
                assert.deepEqual(
                    fs.readFileSync(path.join(fixture.dist, file)),
                    fs.readFileSync(path.join(fixture.project, file)),
                    file,
                );
            }
        });

        it('converts the documentation', () => {
            assert.match(fs.readFileSync(path.join(fixture.dist, 'docs.html'), 'utf-8'), /<h1>Dual Fixture<\/h1>/u);
        });
    });

    describe('package.json', () => {
        it('exports the root and each sub-package, sorted by name', () => {
            const json = readJson(path.join(fixture.dist, 'package.json'));
            const commonJsDeclarations = hasCommonJsDeclarations(files(fixture.dist));
            const exports = Object.fromEntries(
                ['.', './imports', './math', './nested', './parent', './text'].map(entry => [
                    entry,
                    entryConditions(entry === '.' ? './index' : `${entry}/index`, commonJsDeclarations),
                ]),
            );

            assert.deepEqual(json, {
                name: '@fixture/dual',
                version: '1.0.0',
                description: 'A dual ESM and CommonJS package, built like @perfective/common',
                license: 'MIT',
                repository: { type: 'git', url: 'git+https://github.com/perfective/ts.build.git' },
                type: 'module',
                sideEffects: false,
                engines: { node: '>=22' },
                scripts: {},
                dependencies: { '@fixture/vendor': '1.0.0' },
                main: './index.cjs',
                module: './index.js',
                types: './index.d.ts',
                exports,
            });
            // The JSON also checks the order of the entries and their conditions.
            assert.equal(JSON.stringify(json.exports), JSON.stringify(exports));
        });

        it('writes a package.json for each sub-package', () => {
            const commonJsDeclarations = hasCommonJsDeclarations(files(fixture.dist));
            for (const name of ['imports', 'math', 'nested', 'parent', 'text']) {
                const json = readJson(path.join(fixture.dist, `${name}/package.json`));
                const exports = { '.': entryConditions('./index', commonJsDeclarations) };

                assert.deepEqual(json, {
                    name: `@fixture/dual/${name}`,
                    type: 'module',
                    main: './index.cjs',
                    module: './index.js',
                    types: './index.d.ts',
                    exports,
                    sideEffects: false,
                });
                assert.equal(JSON.stringify(json.exports), JSON.stringify(exports), name);
            }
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
            // The side-effect import sets "globalThis.registered".
            const expression = '[module.add(1, 2), globalThis.registered]';

            assert.deepEqual(await importModule(fixture.consumer, '@fixture/dual/imports', expression), {
                file: 'imports/index.js',
                value: [3, true],
            });
            assert.deepEqual(await requireModule(fixture.consumer, '@fixture/dual/imports', expression), {
                file: 'imports/index.cjs',
                value: [3, true],
            });
        });

        it('requires only the CommonJS files of an import that has the ".js" extension', async t => {
            const loaded = await requiredFiles(fixture.consumer, '@fixture/dual/imports');

            // Delete this branch when the CommonJS build changes "./sum.js" to "./sum.cjs".
            // Node.js loads the ES module with require(esm) instead of the CommonJS module.
            if (isDeepStrictEqual(loaded, ['imports/index.cjs', 'imports/register.cjs', 'imports/sum.js'])) {
                t.todo(extendedRequireTodo);
                return;
            }
            assert.deepEqual(loaded, ['imports/index.cjs', 'imports/register.cjs', 'imports/sum.cjs']);
        });

        it('shares one instance of each module between the entry points', async () => {
            const check = [
                'console.log(JSON.stringify([',
                '    root.sum === math.sum,',
                '    root.text.shout === text.shout,',
                "    root.text.word('a') instanceof text.Word,",
                "    text.word('a') instanceof root.text.Word,",
                ']));',
            ];
            const esm = [
                "const root = await import('@fixture/dual');",
                "const math = await import('@fixture/dual/math');",
                "const text = await import('@fixture/dual/text');",
            ];
            const cjs = [
                "const root = require('@fixture/dual');",
                "const math = require('@fixture/dual/math');",
                "const text = require('@fixture/dual/text');",
            ];

            assert.deepEqual(await evaluate(fixture.consumer, 'module', [...esm, ...check].join('\n')), [
                true,
                true,
                true,
                true,
            ]);
            assert.deepEqual(await evaluate(fixture.consumer, 'commonjs', [...cjs, ...check].join('\n')), [
                true,
                true,
                true,
                true,
            ]);
        });

        it('imports a module with a dynamic import', async t => {
            const esm = await settle(
                importModule(fixture.consumer, '@fixture/dual/imports', 'await module.lazySum(1, 2)'),
            );

            // Delete this branch when the ESM build adds the extension to the dynamic imports.
            const missing = installedFile(fixture.consumer, '@fixture/dual', 'imports/sum');
            if (
                /ERR_MODULE_NOT_FOUND/u.test(esm.error?.stderr)
                && esm.error.stderr.includes(`Cannot find module '${missing}' `)
            ) {
                t.todo(dynamicImportTodo);
                return;
            }
            assert.deepEqual(esm, { value: { file: 'imports/index.js', value: 3 } });
        });

        it('requires a module with a dynamic import, and calls the CommonJS module', async () => {
            // Each instance of the module counts the calls of its "sum".
            // A dynamic import of "sum.cjs" (a require or a native import) gets the instance from the require cache.
            // A dynamic import of the ES module "sum.js" calls another instance.
            assert.deepEqual(
                await evaluate(
                    fixture.consumer,
                    'commonjs',
                    [
                        "const path = require('node:path');",
                        "const imports = require('@fixture/dual/imports');",
                        "const sumModule = require(path.join(path.dirname(require.resolve('@fixture/dual')), 'imports', 'sum.cjs'));",
                        'const before = sumModule.sumCalls();',
                        'imports.lazySum(1, 2).then(value => {',
                        '    console.log(JSON.stringify({ value, calls: sumModule.sumCalls() - before }));',
                        '});',
                    ].join('\n'),
                ),
                { value: 3, calls: 1 },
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
                    [['Word', 'greet', 'label', 'lower', 'shout', 'word'], 'a'],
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
            for (const specifier of ['@fixture/dual/math/sum', '@fixture/dual/math/sum.js']) {
                await assert.rejects(importModule(fixture.consumer, specifier), /ERR_PACKAGE_PATH_NOT_EXPORTED/u);
            }
            for (const specifier of ['@fixture/dual/math/sum', '@fixture/dual/math/sum.cjs']) {
                await assert.rejects(requireModule(fixture.consumer, specifier), /ERR_PACKAGE_PATH_NOT_EXPORTED/u);
            }
        });

        it('imports a sub-package with a directory import', async t => {
            const esm = await settle(importModule(fixture.consumer, '@fixture/dual/nested', 'module.sum(1, 1)'));

            // Delete this branch when the ESM build resolves the directory imports.
            const missing = installedFile(fixture.consumer, '@fixture/dual', 'math.js');
            if (
                /ERR_MODULE_NOT_FOUND/u.test(esm.error?.stderr)
                && esm.error.stderr.includes(`Cannot find module '${missing}' `)
            ) {
                t.todo(esmDirectoryImportTodo);
                return;
            }
            assert.deepEqual(esm, { value: { file: 'nested/index.js', value: 2 } });
        });

        it('imports a sub-package with a bare parent import', async t => {
            const esm = await settle(importModule(fixture.consumer, '@fixture/dual/parent', 'module.sum(1, 1)'));

            // Delete this branch when the build adds the extension to the bare parent import.
            if (
                /ERR_UNSUPPORTED_DIR_IMPORT[^\n]*[\\/]@fixture[\\/]dual[\\/]' is not supported/u.test(esm.error?.stderr)
            ) {
                t.todo(bareParentImportTodo);
                return;
            }
            assert.deepEqual(esm, { value: { file: 'parent/index.js', value: 2 } });
        });

        it('requires a sub-package with a bare parent import', async () => {
            assert.deepEqual(await requireModule(fixture.consumer, '@fixture/dual/parent', 'module.sum(1, 1)'), {
                file: 'parent/index.cjs',
                value: 2,
            });
            // The "require('..')" loads the "main" file of "dist/package.json".
            assert.deepEqual(
                (await requiredFiles(fixture.consumer, '@fixture/dual/parent')).filter(file => !file.endsWith('.cjs')),
                [],
            );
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
            "import { sum as parentSum } from '@fixture/dual/parent';",
            "import { greet, label, lower, shout } from '@fixture/dual/text';",
            '',
            'export const add: Operation = mathSum;',
            'export const total: number = answer + sum(1, 2) + add(3, 4) + twice(5) + nestedSum(6, 7) + importsAdd(8, 9);',
            'export const parentTotal: number = parentSum(1, 1);',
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

        it('rejects an invalid call with the "bundler" module resolution', async () => {
            // TypeScript reports an unused "@ts-expect-error" directive (TS2578) when the declarations accept the call.
            const invalid = [
                "import { sum } from '@fixture/dual';",
                "import { word } from '@fixture/dual/text';",
                '',
                '// @ts-expect-error The arguments are numbers.',
                "sum(1, '2');",
                '// @ts-expect-error The sum is a number.',
                'export const total: string = sum(1, 2);',
                '// @ts-expect-error The argument is a string.',
                'word(1);',
                '',
            ].join('\n');

            assert.equal(
                await typeCheck(fixture.consumer, invalid, { module: 'esnext', moduleResolution: 'bundler' }),
                '',
            );
            // The "bundler" check reads the declarations of the "import" condition.
            // The CommonJS declarations (".d.cts") of the "require" condition must reject the calls too.
            if (hasCommonJsDeclarations(files(fixture.dist))) {
                assert.equal(
                    await typeCheck(fixture.consumer, invalid, { module: 'node16', moduleResolution: 'node16' }, 'cts'),
                    '',
                );
            }
        });

        it('type-checks an ES module consumer with the "nodenext" module resolution', async t => {
            const diagnostics = await typeCheck(fixture.consumer, source, {
                module: 'nodenext',
                moduleResolution: 'nodenext',
            });

            // Delete this branch when the declarations have the extensions and resolve the bare parent import.
            const todos = knownLimitations(diagnostics, declarationLimitations);
            if (todos.length > 0) {
                t.todo(todos.join('; '));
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

            // Delete this branch when the declarations have the extensions and resolve the bare parent import.
            // The CommonJS declarations (".d.cts") of the "require" condition must pass.
            const todos = hasCommonJsDeclarations(files(fixture.dist))
                ? []
                : knownLimitations(diagnostics, declarationLimitations);
            if (todos.length > 0) {
                t.todo(todos.join('; '));
                return;
            }
            assert.equal(diagnostics, '');
        });

        // TypeScript 6 allows require(esm) with "nodenext", but not with "node16" or "node18".
        it('type-checks a CommonJS consumer with the "node16" module resolution', async t => {
            const diagnostics = await typeCheck(
                fixture.consumer,
                source,
                { module: 'node16', moduleResolution: 'node16' },
                'cts',
            );

            // Delete this branch when a CommonJS consumer gets CommonJS declarations.
            // TS1479 stays after a fix of the declarations, which removes the other known diagnostics.
            // The CommonJS declarations (".d.cts") of the "require" condition must pass.
            const todos = hasCommonJsDeclarations(files(fixture.dist))
                ? []
                : knownLimitations(diagnostics, [
                      [/error TS1479:/u, commonJsDeclarationsTodo],
                      ...declarationLimitations,
                  ]);
            if (todos.length > 0) {
                t.todo(todos.join('; '));
                return;
            }
            assert.equal(diagnostics, '');
        });

        it('type-checks a consumer that reads the sub-package manifests ("node10" ignores "exports")', async () => {
            assert.equal(
                await typeCheck(
                    fixture.consumer,
                    [
                        "import { answer } from '@fixture/dual';",
                        "import { Operation, sum } from '@fixture/dual/math';",
                        "import { sum as parentSum } from '@fixture/dual/parent';",
                        "import { greet, lower } from '@fixture/dual/text';",
                        '',
                        'export const add: Operation = sum;',
                        'export const words: string[] = [greet(lower("A")), String(add(answer, parentSum(1, 1)))];',
                        '',
                    ].join('\n'),
                    { module: 'commonjs', moduleResolution: 'node10', ignoreDeprecations: '6.0' },
                    'cts',
                ),
                '',
            );
        });
    });
});

// A second build in the same directory after a change of the source.
describe('a dual package rebuild after a change of the source', () => {
    let fixture;

    before(async () => {
        fixture = await buildFixture('dual', {
            // A change of the value and of its public type.
            changes: { 'src/index.ts': content => content.replace('answer: number = 42', "answer: string = '43'") },
            removals: ['src/parent'],
        });
    });

    after(() => {
        fixture?.cleanup();
    });

    it('builds the changed value', async () => {
        assert.deepEqual(await importModule(fixture.consumer, '@fixture/dual', 'module.answer'), {
            file: 'index.js',
            value: '43',
        });
        assert.deepEqual(await requireModule(fixture.consumer, '@fixture/dual', 'module.answer'), {
            file: 'index.cjs',
            value: '43',
        });
    });

    it('builds the changed declarations', async () => {
        const source = [
            "import { answer } from '@fixture/dual';",
            '',
            'export const value: string = answer;',
            '// @ts-expect-error The answer is a string.',
            'export const count: number = answer;',
            '',
        ].join('\n');

        assert.equal(await typeCheck(fixture.consumer, source, { module: 'esnext', moduleResolution: 'bundler' }), '');
        // The "bundler" check reads the declarations of the "import" condition.
        // The CommonJS declarations (".d.cts") of the "require" condition must change too.
        if (hasCommonJsDeclarations(Object.keys(fixture.firstBuild))) {
            assert.equal(
                await typeCheck(fixture.consumer, source, { module: 'node16', moduleResolution: 'node16' }, 'cts'),
                '',
            );
        }
    });

    it('keeps the CommonJS declarations of the first build, without the removed sub-package', () => {
        const commonJsDeclarations = output => output.filter(file => file.endsWith('.d.cts')).sort();

        assert.deepEqual(
            commonJsDeclarations(files(fixture.dist)),
            commonJsDeclarations(Object.keys(fixture.firstBuild)).filter(file => !file.startsWith('parent/')),
        );
        // Each "types" of a "require" condition in the installed package exists.
        const directory = installedFile(fixture.consumer, '@fixture/dual', '.');
        const missing = files(directory)
            .filter(file => file.endsWith('package.json'))
            .flatMap(manifest =>
                Object.values(readJson(path.join(directory, manifest)).exports)
                    .map(conditions => conditions.require?.types)
                    .filter(types => types !== undefined)
                    .map(types => path.posix.join(path.posix.dirname(manifest), types)),
            )
            .filter(file => !fs.existsSync(path.join(directory, file)));
        assert.deepEqual(missing, []);
    });

    it('removes the files and the export of a removed sub-package', async () => {
        assert.deepEqual(
            files(fixture.dist).filter(file => file.startsWith('parent/')),
            [],
        );
        assert.deepEqual(Object.keys(readJson(path.join(fixture.dist, 'package.json')).exports), [
            '.',
            './imports',
            './math',
            './nested',
            './text',
        ]);
        await assert.rejects(importModule(fixture.consumer, '@fixture/dual/parent'), /ERR_PACKAGE_PATH_NOT_EXPORTED/u);
    });
});

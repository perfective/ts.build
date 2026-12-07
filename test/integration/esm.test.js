import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';
import { isDeepStrictEqual } from 'node:util';

import {
    buildFixture,
    files,
    hasOnlyMissingExtensionErrors,
    importModule,
    importSpecifiers,
    readJson,
    requireModule,
    settle,
    snapshot,
    specifiersWithoutExtension,
    staleFiles,
    typeCheck,
} from './fixture.js';

// An ESM-only package, built like @perfective/eslint-config.
describe('an ESM-only package build', () => {
    let fixture;
    // The default consumer does not install the optional peer dependency.
    let withPeer;

    before(async () => {
        fixture = await buildFixture('esm');
        withPeer = fixture.createConsumer('consumer-with-peer', ['@fixture/peer']);
    });

    after(() => {
        fixture?.cleanup();
    });

    describe('output', () => {
        it('emits ES modules and declarations, without CommonJS', () => {
            assert.deepEqual(files(fixture.dist), [
                'alpha/package.json',
                'config/alpha/index.d.ts',
                'config/alpha/index.js',
                'config/beta/index.d.ts',
                'config/beta/index.js',
                'index.d.ts',
                'index.js',
                'level.d.ts',
                'level.js',
                'package.json',
            ]);
        });

        it('adds the extension to each relative import, and removes the type-only exports', () => {
            const esm = fs.readFileSync(path.join(fixture.dist, 'index.js'), 'utf-8');

            assert.deepEqual(importSpecifiers(esm), ['./config/alpha/index.js']);
            assert.doesNotMatch(esm, /AlphaConfig/u);
        });

        it('keeps the package imports and the relative imports that have an extension', () => {
            const alpha = fs.readFileSync(path.join(fixture.dist, 'config/alpha/index.js'), 'utf-8');

            assert.deepEqual(importSpecifiers(alpha), [
                '../../level.js',
                '@fixture/cjs',
                '@fixture/vendor',
                'node:path',
            ]);
        });

        it('adds the ".js" extension to each relative import of each module', () => {
            assert.deepEqual(specifiersWithoutExtension(fixture.dist), []);
        });

        it('writes the same output in a second build in the same directory', () => {
            assert.deepEqual(snapshot(fixture.dist), fixture.firstBuild);
        });

        it('removes the output of an earlier build and the TypeScript build info', () => {
            assert.deepEqual(
                staleFiles.filter(file => fs.existsSync(path.join(fixture.project, file))),
                [],
            );
        });

        it('removes the comments from the JavaScript output', () => {
            assert.doesNotMatch(
                fs.readFileSync(path.join(fixture.dist, 'config/alpha/index.js'), 'utf-8'),
                /already has the "\.js" extension/u,
            );
        });

        it('keeps the documentation comments in the declarations', () => {
            assert.match(
                fs.readFileSync(path.join(fixture.dist, 'config/alpha/index.d.ts'), 'utf-8'),
                /\/\*\*\n \* A configuration of the "alpha" plugin\.\n \*\/\nexport interface AlphaConfig/u,
            );
        });
    });

    describe('package.json', () => {
        it('exports the root and the manual exports, without "main" and "require"', () => {
            const { exports, ...json } = readJson(path.join(fixture.dist, 'package.json'));

            assert.deepEqual(json, {
                name: '@fixture/esm',
                version: '1.0.0',
                description: 'An ESM-only package, built like @perfective/eslint-config',
                license: 'MIT',
                repository: { type: 'git', url: 'git+https://github.com/perfective/ts.build.git' },
                type: 'module',
                sideEffects: false,
                engines: { node: '>=22' },
                scripts: {},
                dependencies: { '@fixture/cjs': '1.0.0', '@fixture/vendor': '1.0.0' },
                peerDependencies: { '@fixture/peer': '1.0.0' },
                peerDependenciesMeta: { '@fixture/peer': { optional: true } },
                module: './index.js',
                types: './index.d.ts',
                files: ['**/package.json', '**/*.js', '**/*.d.ts'],
            });
            // The current exports: the root, and the manual exports with the order of their conditions.
            // The "types" condition outside "import" is a known limitation (refer to ROADMAP.adoc),
            // so each entry can also have the "types" and "default" conditions under "import".
            const entries = {
                '.': { types: './index.d.ts', import: './index.js' },
                './alpha': { import: './config/alpha/index.js', types: './config/alpha/index.d.ts' },
                './beta': { types: './config/beta/index.d.ts', import: './config/beta/index.js' },
            };
            assert.deepEqual(Object.keys(exports), Object.keys(entries));
            for (const [entry, conditions] of Object.entries(entries)) {
                const importOnly = { import: { types: conditions.types, default: conditions.import } };
                const [actual, expected] = isDeepStrictEqual(exports[entry], importOnly)
                    ? [exports[entry].import, importOnly.import]
                    : [exports[entry], conditions];
                // The entries also check the order of the conditions.
                assert.deepEqual(Object.entries(actual), Object.entries(expected), entry);
            }
        });

        it('keeps the sub-package package.json that the gulpfile writes after the build', () => {
            assert.deepEqual(readJson(path.join(fixture.dist, 'alpha/package.json')), {
                name: '@fixture/esm/alpha',
                type: 'module',
                module: '../config/alpha/index.js',
                types: '../config/alpha/index.d.ts',
                exports: {
                    '.': {
                        types: '../config/alpha/index.d.ts',
                        import: '../config/alpha/index.js',
                    },
                },
                sideEffects: false,
            });
        });
    });

    describe('runtime', () => {
        it('imports the root and the manual exports', async () => {
            assert.deepEqual(
                await importModule(
                    fixture.consumer,
                    '@fixture/esm',
                    '[module.name, module.alpha(), module.alphaName()]',
                ),
                {
                    file: 'index.js',
                    value: ['@fixture/esm', { level: 'error' }, 'alpha!'],
                },
            );
            assert.deepEqual(await importModule(fixture.consumer, '@fixture/esm/alpha', 'module.alpha("warn")'), {
                file: 'config/alpha/index.js',
                value: { level: 'warn' },
            });
        });

        it('loads a Node.js built-in module and the default import of a CommonJS package', async () => {
            // The default import of a CommonJS package is its module.exports, not module.exports.default.
            assert.deepEqual(
                await importModule(fixture.consumer, '@fixture/esm/alpha', '[module.separator, module.mark]'),
                { file: 'config/alpha/index.js', value: [path.sep, '!'] },
            );
        });

        it('imports the root without an optional peer dependency, and a sub-path that imports it', async () => {
            assert.deepEqual(await importModule(fixture.consumer, '@fixture/esm', 'module.name'), {
                file: 'index.js',
                value: '@fixture/esm',
            });
            const missing = await settle(importModule(fixture.consumer, '@fixture/esm/beta', 'module.beta()'));
            assert.match(
                missing.error?.stderr ?? '',
                /ERR_MODULE_NOT_FOUND[^\n]*Cannot find package '@fixture\/peer'/u,
            );

            assert.deepEqual(await importModule(withPeer, '@fixture/esm/beta', 'module.beta()'), {
                file: 'config/beta/index.js',
                value: 'beta!',
            });
        });

        it('does not export the internal modules', async () => {
            for (const specifier of ['@fixture/esm/level', '@fixture/esm/config/alpha/index.js']) {
                await assert.rejects(importModule(fixture.consumer, specifier), /ERR_PACKAGE_PATH_NOT_EXPORTED/u);
            }
        });

        it('does not resolve a require', async () => {
            await assert.rejects(requireModule(fixture.consumer, '@fixture/esm'), /ERR_PACKAGE_PATH_NOT_EXPORTED/u);
            await assert.rejects(
                requireModule(fixture.consumer, '@fixture/esm/alpha'),
                /ERR_PACKAGE_PATH_NOT_EXPORTED/u,
            );
        });
    });

    describe('types', () => {
        const source = [
            "import { alpha, name, type AlphaConfig } from '@fixture/esm';",
            "import { alpha as alphaPlugin } from '@fixture/esm/alpha';",
            '',
            "export const config: AlphaConfig = alpha('warn');",
            "export const values: [string, AlphaConfig] = [name, alphaPlugin('error')];",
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
                "import { alpha } from '@fixture/esm';",
                '',
                '// @ts-expect-error The level is "error" or "warn".',
                "alpha('info');",
                '// @ts-expect-error The configuration is not a string.',
                "export const config: string = alpha('warn');",
                '',
            ].join('\n');

            assert.equal(
                await typeCheck(fixture.consumer, invalid, { module: 'esnext', moduleResolution: 'bundler' }),
                '',
            );
        });

        it('type-checks a sub-path that imports an optional peer dependency', async () => {
            const beta = [
                "import { beta } from '@fixture/esm/beta';",
                '',
                'export const value: string = beta();',
                '// @ts-expect-error The value is a string.',
                'export const count: number = beta();',
                '',
            ].join('\n');

            for (const compilerOptions of [
                { module: 'esnext', moduleResolution: 'bundler' },
                // The declarations of this entry point have no relative imports, so "nodenext" passes.
                { module: 'nodenext', moduleResolution: 'nodenext' },
            ]) {
                assert.equal(await typeCheck(withPeer, beta, compilerOptions), '', compilerOptions.moduleResolution);
            }
        });

        it('type-checks an ES module consumer with the "nodenext" module resolution', async t => {
            const diagnostics = await typeCheck(fixture.consumer, source, {
                module: 'nodenext',
                moduleResolution: 'nodenext',
            });

            // Delete this branch when the declarations have the extensions.
            if (hasOnlyMissingExtensionErrors(diagnostics)) {
                t.todo(
                    'The declarations keep relative imports without an extension, which "nodenext" rejects (refer to ROADMAP.adoc)',
                );
                return;
            }
            assert.equal(diagnostics, '');
        });

        // The require of each entry point fails at runtime (refer to "does not resolve a require"),
        // so the correct result is a type error. A fix can change each entry point on its own.
        const entries = {
            '@fixture/esm': [
                "import { alpha, name, type AlphaConfig } from '@fixture/esm';",
                '',
                "export const values: [string, AlphaConfig] = [name, alpha('warn')];",
            ],
            '@fixture/esm/alpha': [
                "import { alpha } from '@fixture/esm/alpha';",
                '',
                "export const config = alpha('error');",
            ],
            '@fixture/esm/beta': [
                "import { beta } from '@fixture/esm/beta';",
                '',
                'export const value: string = beta();',
            ],
        };
        for (const [entry, lines] of Object.entries(entries)) {
            it(`rejects the require of "${entry}" in a CommonJS consumer with the "nodenext" module resolution`, async t => {
                // The consumer has the optional peer dependency of "@fixture/esm/beta".
                const diagnostics = await typeCheck(
                    withPeer,
                    [...lines, ''].join('\n'),
                    { module: 'nodenext', moduleResolution: 'nodenext' },
                    'cts',
                );

                // Delete this branch when the type check of a CommonJS consumer agrees with the runtime.
                // Today, the declarations fail only on their imports without an extension,
                // and after a fix of the declarations, the check passes, because "types" is the first condition.
                if (diagnostics === '' || hasOnlyMissingExtensionErrors(diagnostics)) {
                    t.todo(
                        'A CommonJS consumer type-checks the require of an ESM-only package, which fails at runtime (refer to ROADMAP.adoc)',
                    );
                    return;
                }
                // TypeScript cannot find the types of the import, as Node.js cannot resolve the require.
                assert.deepEqual(
                    diagnostics
                        .split('\n')
                        .filter(line => line.trim() !== '')
                        .map(line => /error TS2307: Cannot find module '([^']+)'/u.exec(line)?.[1]),
                    [entry],
                    diagnostics,
                );
            });
        }

        it('type-checks a consumer that reads the sub-package manifest ("node10" ignores "exports")', async () => {
            assert.equal(
                await typeCheck(
                    fixture.consumer,
                    [
                        "import { name, type AlphaConfig } from '@fixture/esm';",
                        "import { alpha } from '@fixture/esm/alpha';",
                        '',
                        "export const values: [string, AlphaConfig] = [name, alpha('warn')];",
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
describe('an ESM-only package rebuild after a change of the source', () => {
    let fixture;

    before(async () => {
        fixture = await buildFixture('esm', {
            changes: { 'src/level.ts': content => content.replace("= 'error'", "= 'warn'") },
        });
    });

    after(() => {
        fixture?.cleanup();
    });

    it('builds the changed value', async () => {
        assert.deepEqual(await importModule(fixture.consumer, '@fixture/esm', 'module.alpha()'), {
            file: 'index.js',
            value: { level: 'warn' },
        });
    });
});

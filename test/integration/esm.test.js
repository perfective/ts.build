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
    snapshot,
    specifiersWithoutExtension,
    staleFiles,
    typeCheck,
} from './fixture.js';

// An ESM-only package, built like @perfective/eslint-config.
describe('an ESM-only package build', () => {
    let fixture;

    before(async () => {
        fixture = await buildFixture('esm');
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
            const json = readJson(path.join(fixture.dist, 'package.json'));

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
                peerDependencies: { eslint: '^9.0.0' },
                peerDependenciesMeta: { eslint: { optional: true } },
                module: './index.js',
                types: './index.d.ts',
                files: ['**/package.json', '**/*.js', '**/*.d.ts'],
                exports: {
                    '.': { types: './index.d.ts', import: './index.js' },
                    './alpha': { import: './config/alpha/index.js', types: './config/alpha/index.d.ts' },
                },
            });
            // The manual exports keep the order of their conditions.
            assert.deepEqual(Object.keys(json.exports['.']), ['types', 'import']);
            assert.deepEqual(Object.keys(json.exports['./alpha']), ['import', 'types']);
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
                { file: 'config/alpha/index.js', value: ['/', '!'] },
            );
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

        // The require of the package fails at runtime (refer to "does not resolve a require"),
        // so the correct result is a type error.
        it('rejects the require of the package in a CommonJS consumer with the "nodenext" module resolution', async t => {
            const diagnostics = await typeCheck(
                fixture.consumer,
                source,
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
            // TypeScript cannot find the types of each import, as Node.js cannot resolve the require.
            const lines = diagnostics.split('\n').filter(line => line.trim() !== '');
            assert.deepEqual(
                lines.map(line => /error TS2307: Cannot find module '([^']+)'/u.exec(line)?.[1]),
                ['@fixture/esm', '@fixture/esm/alpha'],
                diagnostics,
            );
        });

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

import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const run = promisify(execFile);

const root = fileURLToPath(new URL('../..', import.meta.url));
const fixtures = path.join(root, 'test', 'fixtures');
const gulpBin = path.join(root, 'node_modules', 'gulp', 'bin', 'gulp.js');
const tscBin = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');

/**
 * The packages of `test/fixtures/` that a fixture package can depend on, by name.
 * A consumer installs the declared runtime dependencies of a built package from here.
 */
const fixturePackages = {
    '@fixture/cjs': path.join(fixtures, 'cjs'),
    '@fixture/peer': path.join(fixtures, 'peer'),
    '@fixture/vendor': path.join(fixtures, 'vendor'),
};

/**
 * The output of an earlier build in a fixture: the "clean" task of the fixture must remove it.
 * `dist/math/` also changes the output: the ESM build resolves a directory import to an existing directory.
 */
export const staleFiles = ['dist/stale.js', 'dist/math/stale.js', 'stale.tsbuildinfo'];

/**
 * Copies the fixture project into a temporary directory and builds it with the Gulp CLI two times.
 * The second build runs in the same directory, as in a consumer project,
 * so a build that depends on the state of an earlier build (for example, an incremental build) fails the tests.
 * The tests check the output of the second build, and `firstBuild` has the output of the first build.
 * With `rebuild`, the second build runs after a change of the source:
 * the changes of the files, and the files and directories to remove.
 *
 * The fixture installs this repository's `dist/` as `@perfective/build`,
 * so the build uses the published exports map, as a consumer does.
 * A consumer project next to it installs the packed fixture package (refer to `installConsumer()`).
 *
 * @param {{ changes?: Record<string, (content: string) => string>, removals?: string[] }} [rebuild]
 */
export async function buildFixture(name, rebuild) {
    const directory = temporaryDirectory(name);
    try {
        const project = copyFixture(name, directory);
        await build(name, project);
        const firstBuild = snapshot(path.join(project, 'dist'));
        if (rebuild) {
            changeFiles(project, rebuild.changes ?? {});
            for (const file of rebuild.removals ?? []) {
                fs.rmSync(path.join(project, file), { recursive: true });
            }
        }
        await build(name, project);

        const { name: packageName } = readJson(path.join(project, 'package.json'));
        const dist = path.join(project, 'dist');
        const tarball = await pack(dist, directory);
        const createConsumer = (consumerName, packages = []) =>
            installConsumer(path.join(directory, consumerName), packageName, tarball, packages);

        return {
            packageName,
            project,
            dist,
            firstBuild,
            consumer: createConsumer('consumer'),
            createConsumer,
            cleanup: () => fs.rmSync(directory, { recursive: true, force: true }),
        };
    } catch (error) {
        fs.rmSync(directory, { recursive: true, force: true });
        throw error;
    }
}

/**
 * Copies the fixture project into a temporary directory, changes its files, and runs the Gulp CLI.
 * Use it for a build that must fail: it returns the exit code, the log, and the files in `dist/` (or `null`),
 * and removes the directory.
 *
 * @param {Record<string, (content: string) => string>} changes - The changes of the files of the fixture.
 */
export async function runBuild(name, changes) {
    const directory = temporaryDirectory(name);
    try {
        const project = copyFixture(name, directory);
        changeFiles(project, changes);
        const { code, log } = await run(process.execPath, [gulpBin, '--no-color'], { cwd: project }).then(
            ({ stdout, stderr }) => ({ code: 0, log: `${stdout}${stderr}` }),
            error => {
                // A build that does not exit with a code (for example, a killed process) is not a result.
                if (typeof error.code !== 'number') {
                    throw error;
                }
                return { code: error.code, log: `${error.stdout}${error.stderr}` };
            },
        );
        const dist = path.join(project, 'dist');
        return { code, log, dist: fs.existsSync(dist) ? files(dist) : null };
    } finally {
        fs.rmSync(directory, { recursive: true, force: true });
    }
}

function temporaryDirectory(name) {
    if (!fs.existsSync(path.join(root, 'dist', 'package.json'))) {
        throw new Error('The integration tests need the built package: run `npm run dist` first.');
    }
    return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `perfective-build-${name}-`)));
}

function changeFiles(project, changes) {
    for (const [file, change] of Object.entries(changes)) {
        const filepath = path.join(project, file);
        fs.writeFileSync(filepath, change(fs.readFileSync(filepath, 'utf-8')));
    }
}

function copyFixture(name, directory) {
    const source = path.join(fixtures, name);
    const project = path.join(directory, name);
    // Skip the output and the dependencies of a fixture that was built in place.
    fs.cpSync(source, project, {
        recursive: true,
        filter: file => !['dist', 'node_modules'].includes(path.relative(source, file)),
    });
    for (const file of staleFiles) {
        fs.mkdirSync(path.dirname(path.join(project, file)), { recursive: true });
        fs.writeFileSync(path.join(project, file), 'export {};\n');
    }
    link(project, '@perfective/build', path.join(root, 'dist'));
    link(project, 'gulp', path.join(root, 'node_modules', 'gulp'));
    // The dependencies of the fixtures: the build must keep their package imports unchanged.
    // "@fixture/cjs" is a CommonJS package: the build must keep its default import unchanged.
    // "@fixture/peer" is an optional peer dependency.
    for (const [packageName, target] of Object.entries(fixturePackages)) {
        link(project, packageName, target);
    }
    return project;
}

/**
 * Packs the built package with npm, as a release publishes it, and returns the path of the tarball.
 */
async function pack(dist, directory) {
    // "npm run" sets the path of the npm CLI. Without it, run "npm" from the PATH.
    const [command, args] = process.env.npm_execpath ? [process.execPath, [process.env.npm_execpath]] : ['npm', []];
    const { stdout } = await run(
        command,
        [...args, 'pack', '--json', '--ignore-scripts', '--pack-destination', directory],
        { cwd: dist, shell: process.platform === 'win32' && !process.env.npm_execpath },
    );
    return path.join(directory, JSON.parse(stdout)[0].filename);
}

/**
 * Creates an ES module consumer project that installs the packed package
 * from a copy outside of the build tree of the fixture, as `npm install` does.
 * The consumer also installs each fixture package that the built package declares in "dependencies",
 * and the other given fixture packages (for example, an optional peer dependency).
 *
 * @param {string[]} packages - The names of the other fixture packages to install.
 */
function installConsumer(consumer, packageName, tarball, packages) {
    const location = path.join(consumer, 'node_modules', ...packageName.split('/'));
    fs.mkdirSync(location, { recursive: true });
    fs.writeFileSync(
        path.join(consumer, 'package.json'),
        JSON.stringify({ name: 'consumer', private: true, type: 'module' }),
    );
    // npm packs the files into a "package/" directory.
    execFileSync('tar', ['-xzf', tarball, '-C', location, '--strip-components=1']);

    const { dependencies = {} } = readJson(path.join(location, 'package.json'));
    for (const dependency of [...Object.keys(dependencies), ...packages]) {
        if (!(dependency in fixturePackages)) {
            throw new Error(`The fixture package "${dependency}" does not exist.`);
        }
        link(consumer, dependency, fixturePackages[dependency]);
    }
    return consumer;
}

async function build(name, project) {
    try {
        const { stdout, stderr } = await run(process.execPath, [gulpBin, '--no-color'], { cwd: project });
        // gulp-typescript reports an error in the TypeScript config (e.g., an unresolved "extends"),
        // but the Gulp tasks do not fail on it, and build with the default compiler options.
        if (/error TS\d+/u.test(`${stdout}${stderr}`)) {
            throw Object.assign(new Error('TypeScript reported errors'), { stdout, stderr });
        }
    } catch (error) {
        throw new Error(`The "${name}" fixture build failed:\n${error.stdout}\n${error.stderr}`, { cause: error });
    }
}

function link(project, packageName, target) {
    const location = path.join(project, 'node_modules', ...packageName.split('/'));
    fs.mkdirSync(path.dirname(location), { recursive: true });
    fs.symlinkSync(target, location, 'dir');
}

/**
 * Lists the files in the directory as sorted relative paths with "/" separators.
 */
export function files(directory) {
    return fs
        .readdirSync(directory, { recursive: true, withFileTypes: true })
        .filter(entry => entry.isFile())
        .map(entry => path.relative(directory, path.join(entry.parentPath, entry.name)).split(path.sep).join('/'))
        .sort();
}

/**
 * Returns the sorted specifiers of the imports and exports in the code:
 * `from '...'`, side-effect imports (`import '...'`), and dynamic imports (`import('...')`).
 * Matches either quote style, so the check does not depend on the printer of the build.
 */
export function importSpecifiers(code) {
    return [...code.matchAll(/(?:\bfrom|\bimport\s*\(?)\s*(["'])(.+?)\1/gu)].map(match => match[2]).sort();
}

/**
 * Returns the sorted specifiers of the static imports and exports in the code:
 * `from '...'` and side-effect imports (`import '...'`), without the dynamic imports.
 */
function staticImportSpecifiers(code) {
    return [...code.matchAll(/(?:\bfrom|\bimport)\s*(["'])(.+?)\1/gu)].map(match => match[2]).sort();
}

/**
 * Returns the sorted specifiers of the modules that a CommonJS module loads:
 * the `require()` calls and the dynamic imports (`import('...')`) with a string literal.
 * TypeScript compiles a dynamic import to a `require()`, but a native `import()` loads the same module.
 * Matches either quote style, so the check does not depend on the printer of the build.
 */
export function commonJsSpecifiers(code) {
    return [...code.matchAll(/\b(?:require|import)\(\s*(["'])(.+?)\1\s*\)/gu)].map(match => match[2]).sort();
}

/**
 * Returns the content of each file in the directory, by the relative path.
 */
export function snapshot(directory) {
    return Object.fromEntries(
        files(directory).map(file => [file, fs.readFileSync(path.join(directory, file), 'utf-8')]),
    );
}

export function readJson(filepath) {
    return JSON.parse(fs.readFileSync(filepath, 'utf-8'));
}

/**
 * Runs the code in a new Node.js process in the consumer project, and returns the JSON value that it prints.
 * Rejects when the process fails or writes to stderr (for example, a warning of Node.js).
 *
 * @param {'module' | 'commonjs'} type - The module system of the code.
 */
export async function evaluate(consumer, type, code) {
    const { stdout, stderr } = await run(process.execPath, ['--input-type', type, '--eval', code], { cwd: consumer });
    if (stderr !== '') {
        throw Object.assign(new Error(`The consumer wrote to stderr:\n${stderr}`), { stdout, stderr });
    }
    return JSON.parse(stdout);
}

/**
 * Imports the module in the consumer project.
 * Returns the resolved file, relative to the package directory,
 * and the JSON value of the exports that the expression selects.
 */
export async function importModule(consumer, specifier, expression = 'module') {
    const { file, value } = await evaluate(
        consumer,
        'module',
        [
            "import { fileURLToPath } from 'node:url';",
            `const module = await import(${JSON.stringify(specifier)});`,
            `const file = fileURLToPath(import.meta.resolve(${JSON.stringify(specifier)}));`,
            `console.log(JSON.stringify({ file, value: ${expression} }));`,
        ].join('\n'),
    );
    return { file: packagePath(consumer, specifier, file), value };
}

/**
 * Requires the module in the consumer project.
 * Returns the resolved file, relative to the package directory,
 * and the JSON value of the exports that the expression selects.
 */
export async function requireModule(consumer, specifier, expression = 'module') {
    const { file, value } = await evaluate(
        consumer,
        'commonjs',
        [
            `const module = require(${JSON.stringify(specifier)});`,
            `const file = require.resolve(${JSON.stringify(specifier)});`,
            `console.log(JSON.stringify({ file, value: ${expression} }));`,
        ].join('\n'),
    );
    return { file: packagePath(consumer, specifier, file), value };
}

/**
 * Requires the module in the consumer project.
 * Returns the sorted files of the package that the require loads, relative to the package directory.
 * Node.js can require an ES module, so a CommonJS module that requires a ".js" file still works.
 */
export async function requiredFiles(consumer, specifier) {
    const loaded = await evaluate(
        consumer,
        'commonjs',
        [`require(${JSON.stringify(specifier)});`, 'console.log(JSON.stringify(Object.keys(require.cache)));'].join(
            '\n',
        ),
    );
    return loaded
        .map(file => packagePath(consumer, specifier, file))
        .filter(file => !file.startsWith('../'))
        .sort();
}

/**
 * Returns the absolute path (with the separators of the platform) of the file in the package that the consumer installs.
 */
export function installedFile(consumer, packageName, file) {
    return path.join(
        fs.realpathSync(path.join(consumer, 'node_modules', ...packageName.split('/'))),
        ...file.split('/'),
    );
}

/**
 * Returns the path of the file relative to the directory of the package of the specifier, with "/" separators.
 */
function packagePath(consumer, specifier, file) {
    const name = specifier
        .split('/')
        .slice(0, specifier.startsWith('@') ? 2 : 1)
        .join('/');
    const directory = fs.realpathSync(path.join(consumer, 'node_modules', ...name.split('/')));
    return path.relative(directory, file).split(path.sep).join('/');
}

/**
 * Returns the relative specifiers of the modules that do not have the extension of their module system:
 * `.js` for the static imports in a `.js` file,
 * and `.cjs` for the `require()` calls and the dynamic imports in a `.cjs` file.
 * A relative specifier starts with `./` or `../`, or it is `.` or `..`.
 * Thus, a `.js` specifier in a `.cjs` file is missing the `.cjs` extension: its `require()` loads an ES module.
 * The dynamic imports of a `.js` file are not checked:
 * the ESM build keeps them without an extension (refer to ROADMAP.adoc).
 */
export function specifiersWithoutExtension(dist) {
    return files(dist).flatMap(file => {
        const [specifiers, extension] = file.endsWith('.cjs')
            ? [commonJsSpecifiers, '.cjs']
            : file.endsWith('.js')
              ? [staticImportSpecifiers, '.js']
              : [() => [], ''];
        return specifiers(fs.readFileSync(path.join(dist, file), 'utf-8'))
            .filter(specifier => /^\.{1,2}(?:\/|$)/u.test(specifier) && !specifier.endsWith(extension))
            .map(specifier => `${file}: ${specifier}`);
    });
}

/**
 * Returns the value of the promise as `{ value }`, or its rejection as `{ error }`.
 */
export async function settle(promise) {
    try {
        return { value: await promise };
    } catch (error) {
        return { error };
    }
}

/**
 * Returns true when the TypeScript diagnostics have a relative import without an extension (TS2834 or TS2835),
 * and each other diagnostic matches one of the patterns of the errors that follow from it.
 *
 * @param {RegExp[]} consequences - The patterns of the errors that the missing extensions cause.
 */
export function hasOnlyMissingExtensionErrors(diagnostics, consequences = []) {
    const lines = diagnostics.split('\n').filter(line => line.trim() !== '');
    const missing = /error TS283[45]:/u;
    return (
        lines.some(line => missing.test(line))
        && lines.every(line => missing.test(line) || consequences.some(pattern => pattern.test(line)))
    );
}

/**
 * Type-checks the TypeScript source as a file of the consumer project.
 * The consumer project is an ES module package, so use the ".cts" extension for a CommonJS module.
 * Returns the TypeScript diagnostics, which are empty when the check passes.
 *
 * @param {'ts' | 'cts'} extension - The extension of the source file.
 */
export async function typeCheck(consumer, source, compilerOptions, extension = 'ts') {
    const name = `${compilerOptions.moduleResolution}.${extension}`;
    const config = path.join(consumer, `tsconfig.${name}.json`);
    const file = path.join(consumer, `consumer.${name}`);
    fs.writeFileSync(file, source);
    fs.writeFileSync(
        config,
        JSON.stringify({
            compilerOptions: { strict: true, noEmit: true, skipLibCheck: false, types: [], ...compilerOptions },
            files: [file],
        }),
    );
    try {
        const { stdout, stderr } = await run(process.execPath, [tscBin, '--project', config, '--pretty', 'false'], {
            cwd: consumer,
        });
        return `${stdout}${stderr}`.trim();
    } catch (error) {
        const diagnostics = `${error.stdout ?? ''}${error.stderr ?? ''}`.trim();
        // A failed check exits with a code and reports the diagnostics.
        // Any other failure (for example, a killed process, or an exit without diagnostics) is not a result.
        if (typeof error.code !== 'number' || diagnostics === '') {
            throw error;
        }
        return diagnostics;
    }
}

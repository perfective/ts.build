import { execFile } from 'node:child_process';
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
 * Copies the fixture project into a temporary directory and builds it with the Gulp CLI.
 *
 * The fixture installs this repository's `dist/` as `@perfective/build`,
 * so the build uses the published exports map, as a consumer does.
 * A consumer project next to it installs the built fixture package by name.
 */
export async function buildFixture(name) {
    if (!fs.existsSync(path.join(root, 'dist', 'package.json'))) {
        throw new Error('The integration tests need the built package: run `npm run dist` first.');
    }

    const directory = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), `perfective-build-${name}-`)));
    const project = path.join(directory, name);
    fs.cpSync(path.join(fixtures, name), project, { recursive: true });
    link(project, '@perfective/build', path.join(root, 'dist'));
    link(project, 'gulp', path.join(root, 'node_modules', 'gulp'));
    // A dependency of the fixtures: the build must keep its package imports unchanged.
    link(project, '@fixture/vendor', path.join(fixtures, 'vendor'));

    try {
        const { stdout, stderr } = await run(process.execPath, [gulpBin, '--no-color'], { cwd: project });
        // gulp-typescript reports an error in the TypeScript config (e.g., an unresolved "extends"),
        // but the Gulp tasks do not fail on it, and build with the default compiler options.
        if (/error TS\d+/u.test(`${stdout}${stderr}`)) {
            throw Object.assign(new Error('TypeScript reported errors'), { stdout, stderr });
        }
    } catch (error) {
        fs.rmSync(directory, { recursive: true, force: true });
        throw new Error(`The "${name}" fixture build failed:\n${error.stdout}\n${error.stderr}`, { cause: error });
    }

    const { name: packageName } = JSON.parse(fs.readFileSync(path.join(project, 'package.json'), 'utf-8'));
    const consumer = path.join(directory, 'consumer');
    fs.mkdirSync(consumer);
    fs.writeFileSync(path.join(consumer, 'package.json'), JSON.stringify({ name: 'consumer', private: true }));
    link(consumer, packageName, path.join(project, 'dist'));

    return {
        packageName,
        dist: path.join(project, 'dist'),
        consumer,
        cleanup: () => fs.rmSync(directory, { recursive: true, force: true }),
    };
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
 * Returns the sorted specifiers of the `require()` calls with a string literal in the code.
 * Matches either quote style, so the check does not depend on the printer of the build.
 */
export function requireSpecifiers(code) {
    return [...code.matchAll(/\brequire\(\s*(["'])(.+?)\1\s*\)/gu)].map(match => match[2]).sort();
}

export function readJson(filepath) {
    return JSON.parse(fs.readFileSync(filepath, 'utf-8'));
}

/**
 * Runs the code in a new Node.js process in the consumer project, and returns the JSON value that it prints.
 *
 * @param {'module' | 'commonjs'} type - The module system of the code.
 */
export async function evaluate(consumer, type, code) {
    const { stdout } = await run(process.execPath, ['--input-type', type, '--eval', code], { cwd: consumer });
    return JSON.parse(stdout);
}

/**
 * Imports the module in the consumer project.
 * Returns the resolved file and the JSON value of the exports that the expression selects.
 */
export function importModule(consumer, specifier, expression = 'module') {
    return evaluate(
        consumer,
        'module',
        [
            `const module = await import(${JSON.stringify(specifier)});`,
            `const file = import.meta.resolve(${JSON.stringify(specifier)});`,
            `console.log(JSON.stringify({ file: file.split('/').pop(), value: ${expression} }));`,
        ].join('\n'),
    );
}

/**
 * Requires the module in the consumer project.
 * Returns the resolved file and the JSON value of the exports that the expression selects.
 */
export function requireModule(consumer, specifier, expression = 'module') {
    return evaluate(
        consumer,
        'commonjs',
        [
            `const module = require(${JSON.stringify(specifier)});`,
            `const file = require.resolve(${JSON.stringify(specifier)});`,
            `console.log(JSON.stringify({ file: require('node:path').basename(file), value: ${expression} }));`,
        ].join('\n'),
    );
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
 * Returns true when the TypeScript diagnostics are not empty,
 * and each of them is a relative import without an extension (TS2834 or TS2835).
 */
export function hasOnlyMissingExtensionErrors(diagnostics) {
    const lines = diagnostics.split('\n').filter(line => line.trim() !== '');
    return lines.length > 0 && lines.every(line => /error TS283[45]:/u.test(line));
}

/**
 * Type-checks the TypeScript source as a file of the consumer project.
 * Returns the TypeScript diagnostics, which are empty when the check passes.
 */
export async function typeCheck(consumer, source, compilerOptions) {
    const config = path.join(consumer, `tsconfig.${compilerOptions.moduleResolution}.json`);
    const file = path.join(consumer, `consumer.${compilerOptions.moduleResolution}.ts`);
    fs.writeFileSync(file, source);
    fs.writeFileSync(
        config,
        JSON.stringify({
            compilerOptions: { strict: true, noEmit: true, skipLibCheck: false, types: [], ...compilerOptions },
            files: [file],
        }),
    );
    try {
        await run(process.execPath, [tscBin, '--project', config, '--pretty', 'false'], { cwd: consumer });
        return '';
    } catch (error) {
        return `${error.stdout}${error.stderr}`.trim();
    }
}

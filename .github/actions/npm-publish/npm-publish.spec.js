import assert from 'node:assert/strict';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, beforeEach, describe, it } from 'node:test';

import { fakeGitHub, fakeIo, httpError } from '../lib/testing.js';
import {
    deprecateCommand,
    isRejection,
    ltsTag,
    ltsTagOf,
    metadata,
    npmPublish,
    previousLine,
    unsupported,
    withPublished,
} from './npm-publish.js';

const name = '@perfective/build';
const registry = 'https://registry.example.test/';
const packumentUrl = 'https://registry.example.test/@perfective%2fbuild?write=true';

/**
 * A package document.
 * @param {string[]} versions
 * @param {Record<string, string>} tags
 */
function packument(versions, tags) {
    return { 'versions': Object.fromEntries(versions.map(version => [version, {}])), 'dist-tags': tags };
}

/**
 * A `fetch` that answers each read with the next document, and repeats the last one.
 * An `Error` answer is a failed read.
 * @param {any[]} documents
 */
function registryFetch(documents) {
    const urls = /** @type {string[]} */ ([]);
    /** @type {typeof fetch} */
    const fetch = async url => {
        urls.push(String(url));
        const document = documents.length > 1 ? documents.shift() : documents[0];
        if (document instanceof Error) {
            return new Response('', { status: 503 });
        }
        return new Response(JSON.stringify(document), { status: 200 });
    };
    return { fetch, urls };
}

describe('helpers', () => {
    it('name the LTS dist-tag of a line', () => {
        assert.equal(ltsTag('0', '24'), 'lts-v0.24');
        assert.equal(ltsTag(2, 5), 'lts-v2');
        assert.equal(ltsTagOf('0.23.1'), 'lts-v0.23');
        assert.equal(ltsTagOf('3.1.0-rc.1'), 'lts-v3');
    });

    it('list the versions that no supported dist-tag keeps', () => {
        const meta = {
            'versions': ['1.0.0', '1.1.0', '2.0.0-rc.1', '2.0.0', '2.1.0', '3.0.0-next.0'],
            'dist-tags': { 'latest': '2.1.0', 'lts-v1': '1.1.0', 'next': '3.0.0-next.0' },
        };

        assert.equal(unsupported(meta, ''), '1.0.0 || 2.0.0-rc.1 || 2.0.0');
        assert.equal(unsupported(meta, '2.0.0'), '1.0.0 || 2.0.0-rc.1');
        assert.throws(() => unsupported({ 'versions': ['1.0.0'], 'dist-tags': { next: '1.0.0' } }, ''), {
            message: 'No latest or lts-* dist-tag.',
        });
    });

    it('write the deprecation command', () => {
        assert.deepEqual(deprecateCommand(name, ''), ['No version needs a deprecation.']);
        assert.deepEqual(deprecateCommand(name, '1.0.0 || 1.1.0'), [
            '```sh',
            "npm deprecate '@perfective/build@1.0.0 || 1.1.0' \\",
            "    'Unsupported. Use @perfective/build@latest or an lts-* dist-tag.'",
            '```',
        ]);
    });

    it('write the commands of a new line', () => {
        const meta = { 'versions': ['0.23.0', '0.23.1', '0.24.0'], 'dist-tags': { latest: '0.24.0' } };

        assert.deepEqual(previousLine(name, '0.24.0', '0.23.1', meta), [
            '0.24.0 starts a new line.',
            'To keep the previous line as LTS, give 0.23.1 its dist-tag first,',
            'then deprecate the versions without 0.23.1:',
            '',
            '```sh',
            "npm dist-tag add '@perfective/build@0.23.1' lts-v0.23",
            '```',
            '',
            '```sh',
            "npm deprecate '@perfective/build@0.23.0' \\",
            "    'Unsupported. Use @perfective/build@latest or an lts-* dist-tag.'",
            '```',
            '',
            'To end the previous line, deprecate 0.23.1 too:',
            '',
        ]);
    });

    it('add a published version and its dist-tag', () => {
        const meta = { 'versions': ['1.0.0'], 'dist-tags': { latest: '1.0.0' } };

        assert.deepEqual(withPublished(meta, '1.1.0', 'latest'), {
            'versions': ['1.0.0', '1.1.0'],
            'dist-tags': { latest: '1.1.0' },
        });
        assert.deepEqual(withPublished(meta, '1.0.0', 'lts-v1').versions, ['1.0.0']);
    });

    it('find a rejection of npm', () => {
        assert.equal(isRejection('npm error code E403\nnpm error 403 Forbidden'), true);
        assert.equal(isRejection('npm error code ENEEDAUTH'), true);
        assert.equal(isRejection('npm error code E4031'), false);
        assert.equal(
            isRejection('npm error code E403 You cannot publish over the previously published versions: 1.0.0.'),
            false,
        );
        assert.equal(isRejection('npm error code ETIMEDOUT'), false);
    });
});

describe('metadata', () => {
    it('reads the versions and the dist-tags without the cache', async () => {
        const { fetch, urls } = registryFetch([packument(['1.0.0'], { latest: '1.0.0' })]);

        assert.deepEqual(await metadata(fetch, 'https://registry.example.test', name), {
            'versions': ['1.0.0'],
            'dist-tags': { latest: '1.0.0' },
        });
        assert.deepEqual(urls, [packumentUrl]);
    });

    it('rejects a failed request and a document without versions or dist-tags', async () => {
        await assert.rejects(metadata(registryFetch([new Error()]).fetch, registry, name), {
            message: `${packumentUrl} returned HTTP 503.`,
        });
        for (const document of [
            { 'versions': {}, 'dist-tags': {} },
            { 'versions': [], 'dist-tags': {} },
            { 'versions': null, 'dist-tags': {} },
            { 'versions': { '1.0.0': {} }, 'dist-tags': [] },
            { versions: { '1.0.0': {} } },
        ]) {
            await assert.rejects(metadata(registryFetch([document]).fetch, registry, name), {
                message: `${packumentUrl} has no versions or no dist-tags.`,
            });
        }
    });
});

describe('npmPublish', () => {
    /** @type {string} */
    let temp;
    /** @type {string} */
    let dist;
    /** @type {string} */
    let pendingFile;

    before(async () => {
        temp = await mkdtemp(join(tmpdir(), 'npm-publish-spec-'));
    });

    after(async () => {
        await rm(temp, { recursive: true, force: true });
    });

    beforeEach(async () => {
        dist = await mkdtemp(join(temp, 'dist-'));
        pendingFile = join(dist, 'pending', 'pending.json');
        await writeFile(join(dist, 'package.json'), JSON.stringify({ name, version: '1.2.0' }));
    });

    /**
     * Runs the action.
     * @param {object} options
     * @param {any[]} options.documents The registry documents, in order.
     * @param {Record<string, string>} [options.inputs]
     * @param {Record<string, any>} [options.routes]
     * @param {{ code: number, stderr?: string } | (() => Promise<{ code: number, stderr?: string }>)} [options.publish]
     * The result of `npm publish`, or a function that runs in its place.
     * @param {{ code: number, stdout?: string, stderr?: string }} [options.unzip]
     * @param {{ code: number, stdout?: string, stderr?: string }} [options.config]
     */
    async function publish({
        documents,
        inputs = {},
        routes = {},
        publish = { code: 0 },
        unzip = { code: 0, stdout: '' },
        config = { code: 0, stdout: `${registry}\n` },
    }) {
        const io = fakeIo({
            'token': 'job',
            'repository': 'o/r',
            'name': name,
            'version': '1.2.0',
            'branch': 'main',
            'major': '1',
            'minor': '2',
            'attempt': '1',
            'package-directory': dist,
            'pending-file': pendingFile,
            ...inputs,
        });
        const github = fakeGitHub({
            'GET /repos/o/r/actions/artifacts?name=npm-publish-pending&per_page=100': { artifacts: [] },
            ...routes,
        });
        /** @type {string[][]} */
        const commands = [];
        /** @type {import('../lib/exec.js').Exec} */
        const exec = async (command, args) => {
            commands.push([command, ...args]);
            if (command === 'unzip') {
                return { stderr: '', stdout: '', ...unzip };
            }
            if (args[0] === 'config') {
                return { stderr: '', stdout: '', ...config };
            }
            return { stdout: '', stderr: '', ...(typeof publish === 'function' ? await publish() : publish) };
        };
        let clock = 0;
        /** @type {number[]} */
        const sleeps = [];
        const { fetch } = registryFetch(documents);
        /** @type {Error | null} */
        let error = null;
        try {
            await npmPublish(io, {
                client: () => github,
                exec,
                fetch,
                now: () => clock,
                sleep: async ms => {
                    sleeps.push(ms);
                    clock += ms;
                },
                temp,
            });
        } catch (caught) {
            error = /** @type {Error} */ (caught);
        }
        const pending = await readFile(pendingFile, 'utf8').then(
            text => JSON.parse(text),
            () => null,
        );
        return { io, github, commands, sleeps, error, pending };
    }

    it('rejects a package that is not the release', async () => {
        await writeFile(join(dist, 'package.json'), JSON.stringify({ name, version: '1.1.0' }));
        assert.equal(
            (await publish({ documents: [] })).error?.message,
            `${join(dist, 'package.json')} is not ${name}@1.2.0.`,
        );

        await writeFile(join(dist, 'package.json'), JSON.stringify({ name: 'other', version: '1.2.0' }));
        assert.equal(
            (await publish({ documents: [] })).error?.message,
            `${join(dist, 'package.json')} is not ${name}@1.2.0.`,
        );
    });

    it('rejects a package with publishConfig or tag', async () => {
        for (const field of ['publishConfig', 'tag']) {
            await writeFile(join(dist, 'package.json'), JSON.stringify({ name, version: '1.2.0', [field]: {} }));
            assert.equal(
                (await publish({ documents: [] })).error?.message,
                `${join(dist, 'package.json')} has ${field}.`,
            );
        }
    });

    it('fails when npm cannot read the registry', async () => {
        const { error } = await publish({ documents: [], config: { code: 1, stderr: 'broken\n' } });

        assert.equal(error?.message, 'npm config get registry exited 1: broken');
    });

    it('publishes a new latest version, waits for the registry, and lists the unsupported versions', async () => {
        const before = packument(['1.0.0', '1.1.0'], { latest: '1.1.0' });
        const after = packument(['1.0.0', '1.1.0', '1.2.0'], { latest: '1.2.0' });
        const { io, commands, sleeps, error, pending } = await publish({ documents: [before, before, after] });

        assert.equal(error, null);
        assert.deepEqual(commands, [
            ['npm', 'config', 'get', 'registry'],
            ['npm', 'publish', '--provenance', '--ignore-scripts', '--tag', 'latest', dist],
        ]);
        assert.deepEqual(sleeps, [30_000]);
        assert.equal(pending, null);
        assert.deepEqual(io.lines, [`::notice::Publishing ${name}@1.2.0 with the dist-tag latest.`]);
        assert.equal(
            io.summaryText,
            [
                '### Deprecate the unsupported versions',
                '',
                'Run the commands with your npm login.',
                'They name the versions that were unsupported after this run.',
                '',
                '```sh',
                "npm deprecate '@perfective/build@1.0.0 || 1.1.0' \\",
                "    'Unsupported. Use @perfective/build@latest or an lts-* dist-tag.'",
                '```',
                '',
            ].join('\n'),
        );
    });

    it('reads a manifest with a byte order mark, as jq did', async () => {
        await writeFile(join(dist, 'package.json'), `\uFEFF${JSON.stringify({ name, version: '1.2.0' })}`);
        const { error, commands } = await publish({
            documents: [packument(['0.0.1'], {}), packument(['0.0.1', '1.2.0'], { latest: '1.2.0' })],
        });

        assert.equal(error, null);
        assert.deepEqual(commands[1].slice(0, 2), ['npm', 'publish']);
    });

    it('publishes the first version', async () => {
        const { error, commands } = await publish({
            documents: [packument(['0.0.1'], {}), packument(['0.0.1', '1.2.0'], { latest: '1.2.0' })],
        });

        assert.equal(error, null);
        assert.deepEqual(commands[1].slice(4, 6), ['--tag', 'latest']);
    });

    it('names the previous line when a new major takes latest', async () => {
        await writeFile(join(dist, 'package.json'), JSON.stringify({ name, version: '2.0.0' }));
        const { io, error } = await publish({
            inputs: { version: '2.0.0', major: '2', minor: '0' },
            documents: [
                packument(['1.0.0', '1.1.0'], { latest: '1.1.0' }),
                packument(['1.0.0', '1.1.0', '2.0.0'], { latest: '2.0.0' }),
            ],
        });

        assert.equal(error, null);
        assert.ok(io.summaryText.includes("npm dist-tag add '@perfective/build@1.1.0' lts-v1"));
        assert.ok(io.summaryText.includes("npm deprecate '@perfective/build@1.0.0' \\"));
    });

    it('publishes a prerelease with next', async () => {
        await writeFile(join(dist, 'package.json'), JSON.stringify({ name, version: '1.2.0-rc.1' }));
        const { commands, error } = await publish({
            inputs: { version: '1.2.0-rc.1' },
            documents: [
                packument(['1.1.0'], { latest: '1.1.0' }),
                packument(['1.1.0', '1.2.0-rc.1'], { latest: '1.1.0', next: '1.2.0-rc.1' }),
            ],
        });

        assert.equal(error, null);
        assert.deepEqual(commands[1].slice(4, 6), ['--tag', 'next']);
    });

    it('publishes a backport with the LTS dist-tag of its line', async () => {
        const { commands, error } = await publish({
            inputs: { branch: 'v1.2.x' },
            documents: [
                packument(['1.1.0', '2.0.0'], { latest: '2.0.0' }),
                packument(['1.1.0', '1.2.0', '2.0.0'], { 'latest': '2.0.0', 'lts-v1': '1.2.0' }),
            ],
        });

        assert.equal(error, null);
        assert.deepEqual(commands[1].slice(4, 6), ['--tag', 'lts-v1']);
    });

    it('does not publish a version below latest from main or in the line of latest', async () => {
        const meta = packument(['1.3.0'], { latest: '1.3.0' });

        assert.equal(
            (await publish({ documents: [meta] })).error?.message,
            '1.2.0 from main is lower than latest (1.3.0).',
        );
        assert.equal(
            (await publish({ inputs: { branch: 'v1.2.x' }, documents: [meta] })).error?.message,
            '1.2.0 is in the line of latest (1.3.0), so it cannot get lts-v1. '
                + 'Only the newest minor of an LTS major gets backports, and v0 lines are minors.',
        );
    });

    it('does not move a dist-tag backward', async () => {
        await writeFile(join(dist, 'package.json'), JSON.stringify({ name, version: '1.2.0-rc.1' }));
        const { error, commands } = await publish({
            inputs: { version: '1.2.0-rc.1' },
            documents: [packument(['1.1.0', '1.2.0-rc.2'], { latest: '1.1.0', next: '1.2.0-rc.2' })],
        });

        assert.equal(
            error?.message,
            'The npm dist-tag next is 1.2.0-rc.2, which is not lower than 1.2.0-rc.1. The job does not publish 1.2.0-rc.1, so next does not move backward.',
        );
        assert.equal(commands.length, 1);
    });

    it('does not publish a version above the limits of semver', async () => {
        const version = '9007199254740993.0.0';
        await writeFile(join(dist, 'package.json'), JSON.stringify({ name, version }));
        const { error, commands, pending } = await publish({
            inputs: { version, major: '9007199254740993', minor: '0' },
            documents: [packument(['1.1.0'], { latest: '1.1.0' })],
        });

        assert.equal(error?.message, 'Invalid major version');
        assert.equal(
            commands.some(command => command[1] === 'publish'),
            false,
        );
        assert.equal(pending, null);
    });

    it('removes the pending record when npm rejects the publish', async () => {
        const { error, pending } = await publish({
            documents: [packument(['1.1.0'], { latest: '1.1.0' })],
            publish: { code: 1, stderr: 'npm error code E403\n' },
        });

        assert.equal(
            error?.message,
            `npm rejected ${name}@1.2.0 (1). The pending record is removed, so a later publish is not blocked.`,
        );
        assert.equal(pending, null);
    });

    it('writes the pending record before npm starts, so a cancellation during the publish still uploads it', async () => {
        /** @type {unknown} */
        let during = null;
        const { error, pending } = await publish({
            documents: [packument(['1.1.0'], { latest: '1.1.0' })],
            publish: async () => {
                during = JSON.parse(await readFile(pendingFile, 'utf8'));
                return { code: 1, stderr: 'npm error code E403\n' };
            },
        });

        assert.deepEqual(during, { version: '1.2.0', dist_tag: 'latest', previous: '' });
        assert.match(error?.message ?? '', /^npm rejected /u);
        assert.equal(pending, null);
    });

    it('keeps the pending record when npm cannot start, as the shell did after bash exited 127 or 126', async () => {
        for (const [code, exitCode] of /** @type {const} */ ([
            ['ENOENT', 127],
            ['EACCES', 126],
        ])) {
            const { error, pending, io } = await publish({
                documents: [packument(['1.1.0'], { latest: '1.1.0' })],
                publish: async () => {
                    throw Object.assign(new Error(`spawn npm ${code}`), { code });
                },
            });

            assert.equal(
                error?.message,
                `npm publish exited ${exitCode} for ${name}@1.2.0. npm may already have accepted the version. `
                    + 'The pending record stays, so the next publish does not select a dist-tag from stale data.',
            );
            assert.deepEqual(pending, { version: '1.2.0', dist_tag: 'latest', previous: '' });
            assert.ok(io.lines.includes(`::error::spawn npm ${code}`));
        }
    });

    it('keeps the pending record when npm may have accepted the publish', async () => {
        const { error, pending, io } = await publish({
            documents: [packument(['1.1.0'], { latest: '1.1.0' })],
            publish: { code: 1, stderr: 'npm error code ETIMEDOUT\n' },
        });

        assert.equal(
            error?.message,
            `npm publish exited 1 for ${name}@1.2.0. npm may already have accepted the version. `
                + 'The pending record stays, so the next publish does not select a dist-tag from stale data.',
        );
        assert.deepEqual(pending, { version: '1.2.0', dist_tag: 'latest', previous: '' });
        assert.equal(io.summaryText, '');
    });

    it('writes the commands of a new line when the publish result is lost', async () => {
        await writeFile(join(dist, 'package.json'), JSON.stringify({ name, version: '2.0.0' }));
        const { error, pending, io } = await publish({
            inputs: { version: '2.0.0', major: '2', minor: '0' },
            documents: [packument(['1.0.0', '1.1.0'], { latest: '1.1.0' })],
            publish: {
                code: 1,
                stderr: 'npm error code E403 You cannot publish over the previously published versions\n',
            },
        });

        assert.match(String(error?.message), /^npm publish exited 1 /u);
        assert.deepEqual(pending, { version: '2.0.0', dist_tag: 'latest', previous: '1.1.0' });
        assert.ok(
            io.summaryText.startsWith(
                `npm accepted ${name}@2.0.0 with the dist-tag latest.\nThe registry has not shown it yet.`,
            ),
        );
        assert.ok(io.summaryText.includes('2.0.0 starts a new line.'));
    });

    it('keeps the record and writes the summary when the registry does not show the version', async () => {
        await writeFile(join(dist, 'package.json'), JSON.stringify({ name, version: '2.0.0' }));
        const { error, pending, io, sleeps } = await publish({
            inputs: { version: '2.0.0', major: '2', minor: '0' },
            documents: [
                packument(['1.0.0', '1.1.0'], { latest: '1.1.0' }),
                packument(['1.0.0', '1.1.0'], { latest: '1.1.0' }),
                new Error(),
            ],
        });

        assert.equal(
            error?.message,
            `After 40 minutes, npm does not show ${name}@2.0.0 with latest. The publish-time scan can still be pending. `
                + 'The next publish waits until npm shows 2.0.0 with latest before it selects a dist-tag.',
        );
        assert.equal(sleeps.length, 80);
        assert.deepEqual(pending, { version: '2.0.0', dist_tag: 'latest', previous: '1.1.0' });
        assert.ok(io.summaryText.startsWith(`npm accepted ${name}@2.0.0 with the dist-tag latest.`));
        assert.ok(
            io.summaryText.includes(
                'Run the commands below before the next publish.\n\n### Deprecate the unsupported versions',
            ),
        );
        assert.ok(io.summaryText.includes("npm dist-tag add '@perfective/build@1.1.0' lts-v1"));
    });

    it('does not publish a version that npm already has', async () => {
        const { io, error, commands } = await publish({
            documents: [packument(['1.1.0', '1.2.0'], { 'latest': '1.2.0', 'lts-v0.9': '0.9.0' })],
        });

        assert.equal(error, null);
        assert.equal(commands.length, 1);
        assert.equal(io.lines[0], `::notice::${name}@1.2.0 is already on npm.`);
    });

    it('names the previous line of a version that npm already has with latest', async () => {
        await writeFile(join(dist, 'package.json'), JSON.stringify({ name, version: '2.0.0' }));
        const inputs = { version: '2.0.0', major: '2', minor: '0' };
        const versions = ['1.0.0', '1.1.0', '2.0.0-rc.1', '2.0.0'];

        const missing = await publish({ inputs, documents: [packument(versions, { latest: '2.0.0' })] });
        assert.ok(missing.io.summaryText.includes("npm dist-tag add '@perfective/build@1.1.0' lts-v1"));

        const kept = await publish({
            inputs,
            documents: [packument(versions, { 'latest': '2.0.0', 'lts-v1': '1.1.0' })],
        });
        assert.ok(!kept.io.summaryText.includes('npm dist-tag add'));

        const first = await publish({ inputs, documents: [packument(['2.0.0'], { latest: '2.0.0' })] });
        assert.ok(first.io.summaryText.includes('No version needs a deprecation.'));

        const sameLine = await publish({ documents: [packument(['1.1.0', '1.2.0'], { latest: '1.2.0' })] });
        assert.ok(!sameLine.io.summaryText.includes('npm dist-tag add'));
    });

    it('waits for an earlier attempt of the run', async () => {
        const missing = packument(['1.1.0'], { latest: '1.1.0' });
        const shown = packument(['1.1.0', '1.2.0'], { latest: '1.2.0' });

        const found = await publish({ inputs: { attempt: '2' }, documents: [missing, missing, shown] });
        assert.equal(found.error, null);
        assert.equal(
            found.io.lines[0],
            '::notice::Attempt 2: waiting up to 5 minutes for an earlier publish of 1.2.0.',
        );
        assert.equal(found.commands.length, 1);

        const timeout = await publish({
            inputs: { attempt: '2' },
            documents: [
                missing,
                missing,
                missing,
                missing,
                missing,
                missing,
                missing,
                missing,
                missing,
                missing,
                missing,
                missing,
                shown,
            ],
        });
        assert.equal(timeout.error, null);
        assert.equal(timeout.sleeps.slice(0, 10).length, 10);
        assert.equal(timeout.commands.length, 1);

        const failed = await publish({
            inputs: { attempt: '3' },
            documents: [missing, ...Array.from({ length: 11 }, () => missing), new Error()],
        });
        assert.match(
            String(failed.error?.message),
            /^The registry read failed after the wait for an earlier publish of 1\.2\.0: .* This job does not publish from the data taken before the wait\.$/u,
        );
    });

    describe('a pending publish', () => {
        const artifacts = 'GET /repos/o/r/actions/artifacts?name=npm-publish-pending&per_page=100';
        const record = JSON.stringify({ version: '1.1.0', dist_tag: 'latest', previous: '' });

        /**
         * @param {number} id
         * @param {object} [options]
         * @param {string} [options.created]
         * @param {boolean} [options.expired]
         * @param {number} [options.head]
         * @param {string} [options.name]
         */
        function artifact(
            id,
            {
                created = '2026-12-01T00:00:00Z',
                expired = false,
                head = 1,
                name: artifactName = 'npm-publish-pending',
            } = {},
        ) {
            return {
                id,
                name: artifactName,
                expired,
                created_at: created,
                workflow_run: { id: id * 10, head_repository_id: head, repository_id: 1 },
            };
        }

        /**
         * @param {Record<string, any>} [changes]
         */
        function run(changes = {}) {
            return {
                event: 'push',
                path: '.github/workflows/publish.yaml',
                head_branch: 'v1.1.0',
                head_repository: { id: 1 },
                repository: { id: 1 },
                head_sha: 'abc',
                ...changes,
            };
        }

        const found = {
            [artifacts]: { artifacts: [artifact(7)] },
            'GET /repos/o/r/actions/runs/70': run(),
            'GET /repos/o/r/git/ref/tags/v1.1.0': { object: { type: 'commit', sha: 'abc' } },
            'DOWNLOAD /repos/o/r/actions/artifacts/7/zip': Buffer.from('zip'),
            'DELETE /repos/o/r/actions/artifacts/7': null,
        };
        const ready = packument(['1.1.0'], { latest: '1.1.0' });
        const published = packument(['1.1.0', '1.2.0'], { latest: '1.2.0' });

        it('fails when the artifacts cannot be listed', async () => {
            const { error } = await publish({
                documents: [ready],
                routes: { [artifacts]: () => httpError(500, 'Error') },
            });

            assert.equal(
                error?.message,
                'GitHub cannot list a pending npm publish: GET /fake failed with HTTP 500: Error',
            );
        });

        it('confirms a record that the registry shows and deletes it', async () => {
            const { error, github, io, commands } = await publish({
                documents: [ready, published],
                routes: found,
                unzip: { code: 0, stdout: record },
            });

            assert.equal(error, null);
            assert.deepEqual(github.writes, ['DELETE /repos/o/r/actions/artifacts/7']);
            assert.deepEqual(commands[1].slice(0, 2), ['unzip', '-p']);
            assert.ok(!io.summaryText.includes('is on npm with'));
        });

        it('writes the commands of a new line from the record before it deletes it', async () => {
            const meta = packument(['0.9.0', '1.0.0', '1.1.0'], { latest: '1.1.0' });
            const { error, io } = await publish({
                documents: [meta, published],
                routes: found,
                unzip: { code: 0, stdout: JSON.stringify({ version: '1.1.0', dist_tag: 'latest', previous: '0.9.0' }) },
            });

            assert.equal(error, null);
            assert.ok(
                io.summaryText.startsWith(
                    '### Deprecate the unsupported versions\n\n1.1.0 is on npm with latest.\nRun these commands before the next publish moves latest.\n\n1.1.0 starts a new line.',
                ),
            );
        });

        it('picks the newest record of a tag push in this repository that still points at its commit', async () => {
            const routes = {
                ...found,
                [artifacts]: {
                    artifacts: [
                        artifact(1, { created: '2026-12-05T00:00:00Z', expired: true }),
                        artifact(2, { created: '2026-12-05T00:00:00Z', head: 2 }),
                        artifact(3, { created: '2026-12-05T00:00:00Z', name: 'other' }),
                        artifact(7, { created: '2026-12-01T00:00:00Z' }),
                        artifact(4, { created: '2026-12-04T00:00:00Z' }),
                        artifact(5, { created: '2026-12-03T00:00:00Z' }),
                        artifact(6, { created: '2026-12-02T00:00:00Z' }),
                        artifact(8, { created: '2026-12-02T00:00:00Z' }),
                        artifact(9, { created: '2026-12-02T00:00:00Z' }),
                    ],
                },
                'GET /repos/o/r/actions/runs/40': run({ event: 'workflow_dispatch' }),
                'GET /repos/o/r/actions/runs/50': run({ head_branch: 'main' }),
                'GET /repos/o/r/actions/runs/60': run({ head_branch: 'v1.0.0', head_sha: 'old' }),
                'GET /repos/o/r/actions/runs/80': run({ head_repository: null }),
                'GET /repos/o/r/actions/runs/90': run({ head_branch: 'v0.9.0', head_sha: '' }),
                'GET /repos/o/r/git/ref/tags/v1.0.0': () => httpError(404),
            };
            const { error, github } = await publish({
                documents: [ready, published],
                routes,
                unzip: { code: 0, stdout: record },
            });

            assert.equal(error, null);
            assert.deepEqual(github.writes, ['DELETE /repos/o/r/actions/artifacts/7']);
        });

        it('picks the later of two records with the same time, as sort_by and reverse did', async () => {
            const routes = {
                ...found,
                [artifacts]: {
                    artifacts: [
                        artifact(11, { created: '2026-12-02T00:00:00Z' }),
                        artifact(12, { created: '2026-12-02T00:00:00Z' }),
                        artifact(13, { created: '2026-12-01T00:00:00Z' }),
                    ],
                },
                'GET /repos/o/r/actions/runs/110': run(),
                'GET /repos/o/r/actions/runs/120': run(),
                'GET /repos/o/r/actions/runs/130': run(),
                'DOWNLOAD /repos/o/r/actions/artifacts/12/zip': Buffer.from('zip'),
                'DELETE /repos/o/r/actions/artifacts/12': null,
            };
            const { error, github } = await publish({
                documents: [ready, published],
                routes,
                unzip: { code: 0, stdout: record },
            });

            assert.equal(error, null);
            assert.deepEqual(github.writes, ['DELETE /repos/o/r/actions/artifacts/12']);
        });

        it('follows an annotated tag to its commit', async () => {
            const routes = {
                ...found,
                'GET /repos/o/r/git/ref/tags/v1.1.0': { object: { type: 'tag', sha: 'tagobject' } },
                'GET /repos/o/r/git/tags/tagobject': { object: { sha: 'abc' } },
            };
            const { github } = await publish({ documents: [ready], routes, unzip: { code: 0, stdout: record } });

            assert.deepEqual(github.writes, ['DELETE /repos/o/r/actions/artifacts/7']);
        });

        it('fails when a run or a tag cannot be read', async () => {
            const runError = await publish({
                documents: [ready],
                routes: { ...found, 'GET /repos/o/r/actions/runs/70': () => httpError(500, 'Error') },
            });
            assert.equal(
                runError.error?.message,
                'GitHub cannot read workflow run 70 for artifact 7: GET /fake failed with HTTP 500: Error. This job does not select a dist-tag.',
            );

            const tagError = await publish({
                documents: [ready],
                routes: { ...found, 'GET /repos/o/r/git/ref/tags/v1.1.0': () => httpError(500, 'Error') },
            });
            assert.equal(
                tagError.error?.message,
                'GitHub cannot read refs/tags/v1.1.0 (artifact 7, run 70): GET /fake failed with HTTP 500: Error. This job does not select a dist-tag.',
            );

            for (const ref of [{ object: { type: 'commit', sha: '' } }, { object: {} }, null]) {
                const noCommit = await publish({
                    documents: [ready],
                    routes: { ...found, 'GET /repos/o/r/git/ref/tags/v1.1.0': ref },
                });
                assert.equal(
                    noCommit.error?.message,
                    'GitHub cannot read refs/tags/v1.1.0 (artifact 7, run 70): refs/tags/v1.1.0 has no commit. This job does not select a dist-tag.',
                );
            }
            const noTagObject = await publish({
                documents: [ready],
                routes: {
                    ...found,
                    'GET /repos/o/r/git/ref/tags/v1.1.0': { object: { type: 'tag', sha: 't' } },
                    'GET /repos/o/r/git/tags/t': null,
                },
            });
            assert.match(String(noTagObject.error?.message), /has no commit/u);
        });

        it('fails when the record cannot be downloaded or read', async () => {
            const download = await publish({
                documents: [ready],
                routes: { ...found, 'DOWNLOAD /repos/o/r/actions/artifacts/7/zip': () => httpError(410, 'Gone') },
            });
            assert.equal(
                download.error?.message,
                'GitHub cannot download the pending npm publish (artifact 7, run 70): GET /fake failed with HTTP 410: Gone',
            );

            const unzip = await publish({
                documents: [ready],
                routes: found,
                unzip: { code: 9, stderr: 'not a zip\n' },
            });
            assert.equal(
                unzip.error?.message,
                'The pending npm publish record cannot be read (artifact 7, run 70): not a zip',
            );

            const json = await publish({ documents: [ready], routes: found, unzip: { code: 0, stdout: '{' } });
            assert.match(
                String(json.error?.message),
                /^The pending npm publish record cannot be read \(artifact 7, run 70\): /u,
            );

            for (const stdout of ['{}', '{"version":"1.1.0"}']) {
                const empty = await publish({ documents: [ready], routes: found, unzip: { code: 0, stdout } });
                assert.equal(empty.error?.message, 'The pending npm publish record is empty (artifact 7, run 70).');
            }
        });

        it('fails when the record cannot be deleted', async () => {
            const { error } = await publish({
                documents: [ready],
                routes: { ...found, 'DELETE /repos/o/r/actions/artifacts/7': () => httpError(403, 'Forbidden') },
                unzip: { code: 0, stdout: record },
            });

            assert.equal(
                error?.message,
                'GitHub cannot delete the pending npm publish (artifact 7, run 70): GET /fake failed with HTTP 403: Forbidden. This job does not select a dist-tag.',
            );
        });

        it('waits until the registry shows the pending version with its dist-tag', async () => {
            const missing = packument(['1.0.0'], { latest: '1.0.0' });
            const tagBehind = packument(['1.0.0', '1.1.0'], { latest: '1.0.0' });
            const { error, io, sleeps, github } = await publish({
                documents: [missing, new Error(), tagBehind, ready, published],
                routes: found,
                unzip: { code: 0, stdout: record },
            });

            assert.equal(error, null);
            assert.equal(
                io.lines[0],
                '::notice::Waiting until npm shows 1.1.0 with latest (artifact 7, run 70) before selecting a dist-tag.',
            );
            assert.deepEqual(sleeps.slice(0, 2), [30_000, 30_000]);
            assert.ok(github.writes.includes('DELETE /repos/o/r/actions/artifacts/7'));
        });

        it('does not publish the version of a pending record again', async () => {
            const { io } = await publish({
                documents: [packument(['1.1.0', '1.2.0'], { latest: '1.2.0' })],
                routes: found,
                unzip: { code: 0, stdout: JSON.stringify({ version: '1.2.0', dist_tag: 'latest' }) },
            });

            assert.equal(
                io.lines[0],
                '::notice::A pending record already has 1.2.0 (artifact 7, run 70). This job waits for the registry and does not publish that version again.',
            );
        });

        it('stops after 40 minutes without the pending version or its dist-tag', async () => {
            const tagBehind = packument(['1.0.0', '1.1.0'], { latest: '1.0.0' });
            const behind = await publish({ documents: [tagBehind], routes: found, unzip: { code: 0, stdout: record } });
            assert.equal(
                behind.error?.message,
                'After 40 minutes, dist-tag latest points to 1.0.0, not 1.1.0 (artifact 7, run 70). This job does not select a dist-tag.',
            );
            assert.equal(behind.sleeps.length, 80);

            const noTag = await publish({
                documents: [packument(['1.0.0', '1.1.0'], { next: '1.0.0' })],
                routes: found,
                unzip: { code: 0, stdout: record },
            });
            assert.equal(
                noTag.error?.message,
                'After 40 minutes, dist-tag latest points to nothing, not 1.1.0 (artifact 7, run 70). This job does not select a dist-tag.',
            );

            const missing = await publish({
                documents: [packument(['1.0.0'], { latest: '1.0.0' })],
                routes: found,
                unzip: { code: 0, stdout: record },
            });
            assert.equal(
                missing.error?.message,
                'After 40 minutes, npm does not show 1.1.0 with latest (artifact 7, run 70). This job does not select a dist-tag from stale registry data.',
            );
        });
    });

    it('writes the record next to a missing directory', async () => {
        await rm(join(dist, 'pending'), { recursive: true, force: true });
        await mkdir(dist, { recursive: true });
        const { pending } = await publish({
            documents: [packument(['1.1.0'], { latest: '1.1.0' })],
            publish: { code: 1, stderr: 'timeout' },
        });

        assert.deepEqual(pending, { version: '1.2.0', dist_tag: 'latest', previous: '' });
        await access(pendingFile);
    });
});

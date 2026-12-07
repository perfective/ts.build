// Publish: publish the built package to npm with the dist-tag that its version and branch select,
// wait until the registry shows it, and write the `npm deprecate` and `npm dist-tag` commands for the maintainer.
// The job keeps the `publish` lock while it waits, so one publish at a time reads and moves the dist-tags.
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

import { GitHubError } from '../lib/github.js';
import { parseJson } from '../lib/json.js';
import { isPrerelease, lt, parse, gt as newer, rsort, sort } from '../lib/semver.js';

/** The delay between two registry reads, in milliseconds. */
export const pollInterval = 30_000;
/** A minute, in milliseconds. */
const minute = 60_000;

/**
 * @typedef {object} Metadata
 * @property {string[]} versions
 * @property {Record<string, string>} dist-tags
 */

/**
 * The LTS dist-tag of the line of a major and a minor version.
 * At v0, a minor version change is a breaking change, so each minor is its own line.
 * @param {string | number} major
 * @param {string | number} minor
 * @returns {string}
 */
export function ltsTag(major, minor) {
    return String(major) === '0' ? `lts-v0.${minor}` : `lts-v${major}`;
}

/**
 * The LTS dist-tag of the line of a version.
 * @param {string} version
 * @returns {string}
 */
export function ltsTagOf(version) {
    const { major, minor } = parse(version);
    return ltsTag(major, minor);
}

/**
 * The versions below the highest supported version that no supported dist-tag points to, and that are not `keep`,
 * as an `npm deprecate` range. Prereleases above it (for example, `next`) stay.
 * Only the versions that `latest` and the `lts-*` dist-tags point to stay supported.
 * The range names the exact versions, not an interval:
 * an interval such as `>1.3.2 <2.1.0` would also deprecate a 1.3.3 that a later run publishes to `lts-v1`.
 * @param {Metadata} meta
 * @param {string} keep
 * @returns {string}
 */
export function unsupported(meta, keep) {
    const supported = new Set(
        Object.entries(meta['dist-tags'])
            .filter(([tag]) => tag === 'latest' || tag.startsWith('lts-'))
            .map(([, version]) => version),
    );
    if (supported.size === 0) {
        throw new Error('No latest or lts-* dist-tag.');
    }
    if (keep !== '') {
        supported.add(keep);
    }
    const highest = rsort([...supported])[0];
    return sort(meta.versions)
        .filter(version => lt(version, highest) && !supported.has(version))
        .join(' || ');
}

/**
 * Trusted publishing cannot run `npm deprecate` or `npm dist-tag`,
 * so the maintainer runs the commands with their own login.
 * @param {string} name
 * @param {string} range
 * @returns {string[]}
 */
export function deprecateCommand(name, range) {
    if (range === '') {
        return ['No version needs a deprecation.'];
    }
    return [
        '```sh',
        `npm deprecate '${name}@${range}' \\`,
        `    'Unsupported. Use ${name}@latest or an lts-* dist-tag.'`,
        '```',
    ];
}

/**
 * The LTS commands for a new line: `published` took `latest` from `displaced`.
 * @param {string} name
 * @param {string} published
 * @param {string} displaced
 * @param {Metadata} meta
 * @returns {string[]}
 */
export function previousLine(name, published, displaced, meta) {
    const keep = unsupported(meta, displaced);
    return [
        `${published} starts a new line.`,
        `To keep the previous line as LTS, give ${displaced} its dist-tag first,`,
        `then deprecate the versions without ${displaced}:`,
        '',
        '```sh',
        `npm dist-tag add '${name}@${displaced}' ${ltsTagOf(displaced)}`,
        '```',
        '',
        ...deprecateCommand(name, keep),
        '',
        `To end the previous line, deprecate ${displaced} too:`,
        '',
    ];
}

/**
 * The metadata after a publish that the registry does not show yet.
 * @param {Metadata} meta
 * @param {string} version
 * @param {string} tag
 * @returns {Metadata}
 */
export function withPublished(meta, version, tag) {
    return {
        'versions': [...new Set([...meta.versions, version])],
        'dist-tags': { ...meta['dist-tags'], [tag]: version },
    };
}

/**
 * npm rejected the publish: a 4xx error that is not a version that npm already has.
 * @param {string} stderr
 * @returns {boolean}
 */
export function isRejection(stderr) {
    return (
        !stderr.includes('cannot publish over the previously published versions')
        && /code E(?:401|NEEDAUTH|404|403|400|422)(?:[^0-9]|$)/mu.test(stderr)
    );
}

/**
 * Reads the versions and the dist-tags from the package document of the registry.
 * `npm view` reads the `latest` version, and prints nothing with exit code 0 when there is none.
 * `?write=true` skips the registry cache.
 * A failed request or a document without versions or dist-tags throws.
 * @param {typeof fetch} fetch
 * @param {string} registry
 * @param {string} name
 * @returns {Promise<Metadata>}
 */
export async function metadata(fetch, registry, name) {
    const base = registry.replace(/\/?$/u, '/');
    const url = new URL(`${name.replace('/', '%2f')}?write=true`, base);
    /** @type {(value: unknown) => value is Record<string, any>} */
    const isObject = value => typeof value === 'object' && value !== null && !Array.isArray(value);
    const response = await fetch(url, { headers: { accept: 'application/json' } });
    if (!response.ok) {
        throw new Error(`${url} returned HTTP ${response.status}.`);
    }
    const packument = await response.json();
    if (
        !isObject(packument.versions)
        || Object.keys(packument.versions).length === 0
        || !isObject(packument['dist-tags'])
    ) {
        throw new Error(`${url} has no versions or no dist-tags.`);
    }
    return { 'versions': Object.keys(packument.versions), 'dist-tags': packument['dist-tags'] };
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 * @param {import('../lib/exec.js').Exec} dependencies.exec
 * @param {typeof fetch} dependencies.fetch
 * @param {() => number} dependencies.now
 * @param {(milliseconds: number) => Promise<unknown>} dependencies.sleep
 * @param {string} dependencies.temp
 */
export async function npmPublish(io, { client, exec, fetch, now, sleep, temp }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const name = io.required('name');
    const version = io.required('version');
    const branch = io.required('branch');
    const major = io.required('major');
    const minor = io.required('minor');
    const attempt = io.required('attempt');
    const packageDirectory = io.required('package-directory');
    const pendingFile = io.required('pending-file');

    const manifest = parseJson(await readFile(join(packageDirectory, 'package.json'), 'utf8'));
    if (manifest.name !== name || manifest.version !== version) {
        throw new Error(`${join(packageDirectory, 'package.json')} is not ${name}@${version}.`);
    }
    // npm applies `publishConfig` (for example, `registry`) before the OIDC exchange, also with --ignore-scripts.
    // npm writes the dist-tag from a top-level `tag` instead of `--tag`.
    // This package has neither, so the artifact must not have them.
    for (const field of ['publishConfig', 'tag']) {
        if (Object.hasOwn(manifest, field)) {
            throw new Error(`${join(packageDirectory, 'package.json')} has ${field}.`);
        }
    }

    const config = await exec('npm', ['config', 'get', 'registry']);
    if (config.code !== 0) {
        throw new Error(`npm config get registry exited ${config.code}: ${config.stderr.trim()}`);
    }
    const registry = config.stdout.trim();
    const read = () => metadata(fetch, registry, name);
    /** @type {Metadata} */
    let meta;
    const hasVersion = () => meta.versions.includes(version);
    // The exact key: `npm view <package> dist-tags.lts-v0.5` would split the tag on the dot.
    const tagVersion = (/** @type {string} */ tag) => meta['dist-tags'][tag] ?? '';

    /**
     * Reads the metadata until npm shows the version (and the dist-tag at the version, when it is set),
     * for at most the given minutes. A failed read during the wait is retried and does not clear the metadata.
     * @param {string} tag
     * @param {number} minutes
     * @returns {Promise<boolean>}
     */
    async function waitFor(tag, minutes) {
        const deadline = now() + minutes * minute;
        for (;;) {
            try {
                meta = await read();
                if (hasVersion() && (tag === '' || tagVersion(tag) === version)) {
                    return true;
                }
            } catch {
                // The read is retried until the deadline.
            }
            if (now() >= deadline) {
                return false;
            }
            await sleep(pollInterval);
        }
    }

    /**
     * The commit of `refs/tags/<tag>`, `null` when the tag does not exist.
     * @param {string} tag
     * @returns {Promise<string | null>}
     */
    async function tagCommit(tag) {
        /** @type {any} */
        let ref;
        try {
            ref = await github.get(`/repos/${repository}/git/ref/tags/${tag}`);
        } catch (error) {
            if (error instanceof GitHubError && error.status === 404) {
                return null;
            }
            throw error;
        }
        /** @type {string | undefined} */
        let sha = ref?.object?.sha;
        if (ref?.object?.type === 'tag') {
            sha = (await github.get(`/repos/${repository}/git/tags/${sha}`))?.object?.sha;
        }
        if (typeof sha !== 'string' || sha === '') {
            throw new Error(`refs/tags/${tag} has no commit`);
        }
        return sha;
    }

    /**
     * Waits for the newest unexpired `npm-publish-pending` artifact from a publish of a `v*` tag.
     * A rerun keeps the run id, so an earlier attempt of this run is included.
     * A timeout there released the `publish` lock while npm still hid that version.
     * A record from another workflow, branch, or fork is ignored.
     * `refs/tags/` plus the head branch must point at the run's commit.
     * This job waits until the registry shows that version and dist-tag,
     * and it does not select a dist-tag before then.
     */
    async function awaitPendingPublish() {
        /** @type {any} */
        let list;
        try {
            list = await github.get(`/repos/${repository}/actions/artifacts?name=npm-publish-pending&per_page=100`);
        } catch (error) {
            throw new Error(`GitHub cannot list a pending npm publish: ${error.message}`, { cause: error });
        }
        /** @type {any[]} */
        const candidates = list.artifacts
            .filter(
                /** @param {any} artifact */ artifact =>
                    artifact.name === 'npm-publish-pending'
                    && !artifact.expired
                    && artifact.workflow_run.head_repository_id === artifact.workflow_run.repository_id,
            )
            // As `sort_by(.created_at) | reverse` in the shell: a stable sort, oldest first, and then reversed,
            // so of two records with the same time, the later one in the list comes first.
            .sort(
                /** @type {(a: any, b: any) => number} */ (a, b) =>
                    Number(a.created_at > b.created_at) - Number(a.created_at < b.created_at),
            )
            .reverse();
        /** @type {any} */
        let pending = null;
        for (const candidate of candidates) {
            const runId = candidate.workflow_run.id;
            /** @type {any} */
            let run;
            try {
                run = await github.get(`/repos/${repository}/actions/runs/${runId}`);
            } catch (error) {
                throw new Error(
                    `GitHub cannot read workflow run ${runId} for artifact ${candidate.id}: ${error.message}. `
                        + 'This job does not select a dist-tag.',
                    { cause: error },
                );
            }
            // A `v*` branch is not a tag. The ref must point at this run's commit.
            if (
                run.event !== 'push'
                || run.path !== '.github/workflows/publish.yaml'
                || !String(run.head_branch).startsWith('v')
                || run.head_repository?.id !== run.repository.id
                || !run.head_sha
            ) {
                continue;
            }
            /** @type {string | null} */
            let sha;
            try {
                sha = await tagCommit(run.head_branch);
            } catch (error) {
                throw new Error(
                    `GitHub cannot read refs/tags/${run.head_branch} (artifact ${candidate.id}, run ${runId}): ${error.message}. `
                        + 'This job does not select a dist-tag.',
                    { cause: error },
                );
            }
            if (sha === run.head_sha) {
                pending = candidate;
                break;
            }
        }
        if (pending === null) {
            return;
        }
        const id = pending.id;
        const runId = pending.workflow_run.id;
        const where = `(artifact ${id}, run ${runId})`;

        /** @type {Buffer} */
        let archive;
        try {
            archive = await github.download(`/repos/${repository}/actions/artifacts/${id}/zip`);
        } catch (error) {
            throw new Error(`GitHub cannot download the pending npm publish ${where}: ${error.message}`, {
                cause: error,
            });
        }
        /** @type {{ version?: string, dist_tag?: string, previous?: string }} */
        let record;
        const directory = await mkdtemp(join(temp, 'npm-publish-'));
        try {
            const file = join(directory, 'pending.zip');
            await writeFile(file, archive);
            const unzipped = await exec('unzip', ['-p', file]);
            if (unzipped.code !== 0) {
                throw new Error(unzipped.stderr.trim());
            }
            record = JSON.parse(unzipped.stdout);
        } catch (error) {
            throw new Error(`The pending npm publish record cannot be read ${where}: ${error.message}`, {
                cause: error,
            });
        } finally {
            await rm(directory, { recursive: true, force: true });
        }
        const pendingVersion = record.version ?? '';
        const tag = record.dist_tag ?? '';
        const recordPrevious = record.previous ?? '';
        if (pendingVersion === '' || tag === '') {
            throw new Error(`The pending npm publish record is empty ${where}.`);
        }
        // A new run for this tag must not publish a version npm already accepted.
        if (pendingVersion === version) {
            io.notice(
                `A pending record already has ${version} ${where}. `
                    + 'This job waits for the registry and does not publish that version again.',
            );
        }
        const pendingState = () => {
            if (!meta.versions.includes(pendingVersion)) {
                return 'missing';
            }
            return tagVersion(tag) === pendingVersion ? 'ready' : 'tag';
        };
        // A lost response stored the `latest` this version displaced. Write those commands before the record is deleted.
        // A failed delete leaves the record in place, and this job must not select a dist-tag while it matches the registry.
        const confirm = async () => {
            if (recordPrevious !== '') {
                io.summary(
                    [
                        '### Deprecate the unsupported versions',
                        '',
                        `${pendingVersion} is on npm with ${tag}.`,
                        `Run these commands before the next publish moves ${tag}.`,
                        '',
                        ...previousLine(name, pendingVersion, recordPrevious, meta),
                        ...deprecateCommand(name, unsupported(meta, '')),
                    ].join('\n'),
                );
            }
            try {
                await github.delete(`/repos/${repository}/actions/artifacts/${id}`);
            } catch (error) {
                throw new Error(
                    `GitHub cannot delete the pending npm publish ${where}: ${error.message}. This job does not select a dist-tag.`,
                    { cause: error },
                );
            }
        };

        let state = pendingState();
        if (state === 'ready') {
            await confirm();
            return;
        }
        // The version can appear before its dist-tag moves.
        // Poll until the deadline, and name the last tag value if it still differs.
        let observed = state === 'tag' ? tagVersion(tag) : '';
        io.notice(`Waiting until npm shows ${pendingVersion} with ${tag} ${where} before selecting a dist-tag.`);
        const deadline = now() + 40 * minute;
        for (;;) {
            // A failed read is retried until the deadline, and the state stays the state of the last read.
            const fresh = await read().then(
                next => next,
                () => null,
            );
            if (fresh !== null) {
                meta = fresh;
                state = pendingState();
                if (state === 'ready') {
                    await confirm();
                    return;
                }
                if (state === 'tag') {
                    observed = tagVersion(tag);
                }
            }
            if (now() >= deadline) {
                if (state === 'tag') {
                    throw new Error(
                        `After 40 minutes, dist-tag ${tag} points to ${observed || 'nothing'}, not ${pendingVersion} ${where}. `
                            + 'This job does not select a dist-tag.',
                    );
                }
                throw new Error(
                    `After 40 minutes, npm does not show ${pendingVersion} with ${tag} ${where}. `
                        + 'This job does not select a dist-tag from stale registry data.',
                );
            }
            await sleep(pollInterval);
        }
    }

    // The `publish` group runs one publish at a time, so the metadata cannot change after this read,
    // except by the scan of an earlier attempt of this run or of a pending publish.
    meta = await read();
    await awaitPendingPublish();
    if (!hasVersion() && attempt !== '1') {
        // An earlier attempt can have published the version while npm still scans it.
        // The wait is short, because it holds the `publish` lock also after an attempt that failed before `npm publish`.
        // After a too-short wait, `npm publish` fails: npm refuses a version that it already accepted.
        io.notice(`Attempt ${attempt}: waiting up to 5 minutes for an earlier publish of ${version}.`);
        if (!(await waitFor('', 5))) {
            // Do not publish from the snapshot taken before this wait.
            try {
                meta = await read();
            } catch (error) {
                throw new Error(
                    `The registry read failed after the wait for an earlier publish of ${version}: ${error.message}. `
                        + 'This job does not publish from the data taken before the wait.',
                    { cause: error },
                );
            }
        }
    }

    // Set when the registry wait times out, so the summary below is still written.
    let registryTimeout = false;
    // The `latest` version before this publish, when this publish starts a new line.
    let previous = '';
    let distTag = '';
    if (hasVersion()) {
        io.notice(`${name}@${version} is already on npm.`);
        // A rerun after the wait of an earlier attempt timed out writes the summary of that publish.
        // When this version has `latest`, the previous `latest` is the newest lower stable version.
        // It needs the commands of a new line while its line has no `lts-*` dist-tag.
        if (tagVersion('latest') === version) {
            const lower = rsort(meta.versions.filter(other => !isPrerelease(other) && lt(other, version)))[0] ?? '';
            if (lower !== '' && ltsTagOf(lower) !== ltsTag(major, minor) && tagVersion(ltsTagOf(lower)) === '') {
                previous = lower;
            }
        }
    } else {
        if (version.includes('-')) {
            distTag = 'next';
        } else {
            const latest = tagVersion('latest');
            if (latest === '' || newer(version, latest)) {
                // The highest stable version, from `main` or from a `vX.Y.x` branch.
                distTag = 'latest';
                if (latest !== '' && ltsTagOf(latest) !== ltsTag(major, minor)) {
                    previous = latest;
                }
            } else if (branch === 'main') {
                throw new Error(`${version} from main is lower than latest (${latest}).`);
            } else {
                distTag = ltsTag(major, minor);
                // `latest` already supports its own line, so a lower version of that line is not an LTS release:
                // its LTS dist-tag would keep it supported, and a deprecation would list the newer versions of the line.
                if (distTag === ltsTagOf(latest)) {
                    throw new Error(
                        `${version} is in the line of latest (${latest}), so it cannot get ${distTag}. `
                            + 'Only the newest minor of an LTS major gets backports, and v0 lines are minors.',
                    );
                }
            }
        }
        // `npm publish --tag` always moves the dist-tag, so a version that is not newer must not get it.
        const current = tagVersion(distTag);
        if (current !== '' && !newer(version, current)) {
            throw new Error(
                `The npm dist-tag ${distTag} is ${current}, which is not lower than ${version}. `
                    + `The job does not publish ${version}, so ${distTag} does not move backward.`,
            );
        }
        io.notice(`Publishing ${name}@${version} with the dist-tag ${distTag}.`);
        // npm can accept the version and still exit with an error, for example a response timeout.
        // The job writes the record before npm starts, so a failure or a cancellation during the publish
        // (the runner stops this process, and npm may already have accepted the version) still uploads it.
        // A 4xx rejection removes it. A lost response keeps it, and so does npm that cannot start, as in the shell.
        // A cancellation between the write and the start of npm keeps a record of a version that npm never got:
        // the maintainer deletes it (refer to AGENTS.md).
        await mkdir(dirname(pendingFile), { recursive: true });
        await writeFile(pendingFile, `${JSON.stringify({ version, dist_tag: distTag, previous }, null, 2)}\n`);
        /** @type {import('../lib/exec.js').ExecResult} */
        let published;
        try {
            published = await exec(
                'npm',
                ['publish', '--provenance', '--ignore-scripts', '--tag', distTag, packageDirectory],
                {
                    stream: true,
                },
            );
        } catch (error) {
            // npm did not start. The shell got the exit code of bash, which is not a rejection, so the record stays:
            // 127 when bash cannot find the command, and 126 when it cannot run it.
            const failure = /** @type {NodeJS.ErrnoException} */ (error);
            io.error(failure.message);
            published = { code: failure.code === 'ENOENT' ? 127 : 126, stdout: '', stderr: `${failure.message}\n` };
        }
        if (published.code !== 0 && isRejection(published.stderr)) {
            await rm(pendingFile, { force: true });
            throw new Error(
                `npm rejected ${name}@${version} (${published.code}). The pending record is removed, so a later publish is not blocked.`,
            );
        }
        if (published.code !== 0) {
            if (previous !== '') {
                // `meta` is still the read from before this publish.
                // The commands name the versions that are unsupported after this publish.
                meta = withPublished(meta, version, distTag);
                io.summary(
                    [
                        `npm accepted ${name}@${version} with the dist-tag ${distTag}.`,
                        'The registry has not shown it yet.',
                        `Confirm that ${distTag} has moved to ${version} before you run npm deprecate.`,
                        `The previous version stays supported while it still holds ${distTag}.`,
                        '',
                        '### Deprecate the unsupported versions',
                        '',
                        ...previousLine(name, version, previous, meta),
                        ...deprecateCommand(name, unsupported(meta, '')),
                    ].join('\n'),
                );
            }
            throw new Error(
                `npm publish exited ${published.code} for ${name}@${version}. npm may already have accepted the version. `
                    + 'The pending record stays, so the next publish does not select a dist-tag from stale data.',
            );
        }
        if (await waitFor(distTag, 40)) {
            await rm(pendingFile, { force: true });
        } else {
            // The summary below is written before this step fails,
            // so the previous line is named before the next publish moves `latest`.
            registryTimeout = true;
        }
    }

    if (registryTimeout) {
        // `meta` is the last successful read, from before this version was visible.
        // The commands name the versions that are unsupported after this publish.
        meta = withPublished(meta, version, distTag);
        io.summary(
            [
                `npm accepted ${name}@${version} with the dist-tag ${distTag}.`,
                'The registry has not shown it yet.',
                `Confirm that ${distTag} has moved to ${version} before you run npm deprecate.`,
                `The previous version stays supported while it still holds ${distTag}.`,
                'Run the commands below before the next publish.',
                '',
            ].join('\n'),
        );
    }
    io.summary(
        [
            '### Deprecate the unsupported versions',
            '',
            'Run the commands with your npm login.',
            'They name the versions that were unsupported after this run.',
            '',
            // A new line takes `latest`, and the previous line has no `lts-*` dist-tag yet.
            ...(previous === '' ? [] : previousLine(name, version, previous, meta)),
            ...deprecateCommand(name, unsupported(meta, '')),
        ].join('\n'),
    );
    if (registryTimeout) {
        throw new Error(
            `After 40 minutes, npm does not show ${name}@${version} with ${distTag}. The publish-time scan can still be pending. `
                + `The next publish waits until npm shows ${version} with ${distTag} before it selects a dist-tag.`,
        );
    }
}

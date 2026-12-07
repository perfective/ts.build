// Publish: check the release tag through the GitHub API, before the build.
// `actions/checkout` does not keep the annotated tag object, and GitHub verifies the signature.
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

import { GitHubError } from '../lib/github.js';
import { parseJson } from '../lib/json.js';

const tagPattern = /^v(?<major>[0-9]+)\.(?<minor>[0-9]+)\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/u;
const badStatus = /^\[GNUPG:\] (?:BADSIG|ERRSIG|EXPSIG|EXPKEYSIG|REVKEYSIG) /mu;

/**
 * The pinned keys: one key on each line, without spaces.
 * @param {string} keys
 * @returns {string[]}
 */
export function pinnedKeys(keys) {
    return keys
        .split('\n')
        .map(line => line.replaceAll(/[ \t\r]/gu, ''))
        .filter(line => line !== '');
}

/**
 * The key of a good SSH signature in the output of `ssh-keygen -Y check-novalidate`, or an empty string.
 * @param {string} output
 * @returns {string}
 */
export function sshKey(output) {
    return /^Good "git" signature with .* key (?<key>SHA256:\S*)$/mu.exec(output)?.groups.key ?? '';
}

/**
 * The signing key and the primary key of a good GPG signature, from the status lines of `gpg --verify`.
 * gpg must succeed with GOODSIG and VALIDSIG, and without a revoked, expired, or bad status.
 * VALIDSIG <signing key fingerprint> ... <primary key fingerprint>
 * @param {number} code
 * @param {string} status
 * @returns {{ key: string, primary: string }}
 */
export function gpgKeys(code, status) {
    if (code !== 0 || !/^\[GNUPG:\] GOODSIG /mu.test(status) || badStatus.test(status)) {
        return { key: '', primary: '' };
    }
    const validsig = status
        .split('\n')
        .map(line => line.trim().split(/\s+/u))
        .find(fields => fields[0] === '[GNUPG:]' && fields[1] === 'VALIDSIG');
    return { key: (validsig?.[2] ?? '').toUpperCase(), primary: (validsig?.[11] ?? '').toUpperCase() };
}

/**
 * The `== vX.Y.Z` section of the changelog, without the leading and trailing blank lines.
 * @param {string} changelog
 * @param {string} version
 * @returns {string}
 */
export function changelogSection(changelog, version) {
    const lines = changelog.split('\n');
    const heading = `== v${version}`;
    const start = lines.indexOf(heading);
    if (start < 0) {
        return '';
    }
    // As the `awk` script of the shell did, a repeated heading of the version is skipped, and it does not end the section.
    /** @type {string[]} */
    const section = [];
    for (const line of lines.slice(start + 1)) {
        if (line === heading) {
            continue;
        }
        if (line.startsWith('== ')) {
            break;
        }
        section.push(line);
    }
    while (section.length > 0 && section[0] === '') {
        section.shift();
    }
    while (section.length > 0 && section.at(-1) === '') {
        section.pop();
    }
    return section.join('\n');
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 * @param {import('../lib/exec.js').Exec} dependencies.exec
 * @param {string} dependencies.temp The directory for the signature files.
 */
export async function publishTag(io, { client, exec, temp }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const tag = io.required('tag');
    // The commit of the tag push. A rerun keeps it, also when the tag ref moves.
    const commit = io.required('commit');
    const signingKeys = io.input('signing-keys');
    const gpgPublicKeys = io.input('gpg-keys');

    const match = tagPattern.exec(tag);
    if (match === null) {
        throw new Error(`${tag} is not a vX.Y.Z or vX.Y.Z-<prerelease> tag.`);
    }
    const { major, minor } = match.groups;
    const backport = `v${major}.${minor}.x`;
    const version = tag.slice(1);

    const ref = await github.get(`/repos/${repository}/git/ref/tags/${tag}`);
    if (ref.object.type !== 'tag') {
        throw new Error(`${tag} is a lightweight tag. Push a signed annotated tag: git tag -s ${tag}.`);
    }
    const object = await github.get(`/repos/${repository}/git/tags/${ref.object.sha}`);
    if (object.verification?.verified !== true) {
        throw new Error(`GitHub does not verify the signature of ${tag}: ${object.verification?.reason}.`);
    }

    // GitHub verifies a signature from the key of any user, so the signer key must also be pinned.
    // Each check verifies the signature itself and reads the key that verified it.
    // The issuer fingerprint in a GPG signature is only a hint: an unhashed one is not signed.
    const pinned = pinnedKeys(signingKeys);
    if (pinned.length === 0) {
        throw new Error('The RELEASE_SIGNING_KEYS repository variable is empty.');
    }
    /** @type {string} */
    const signature = object.verification.signature ?? '';
    /** @type {string} */
    const payload = object.verification.payload ?? '';
    const directory = await mkdtemp(join(temp, 'publish-tag-'));
    let key = '';
    let primary = '';
    try {
        const signatureFile = join(directory, 'tag.sig');
        const payloadFile = join(directory, 'tag.payload');
        await writeFile(signatureFile, `${signature}\n`);
        await writeFile(payloadFile, payload);
        const firstLine = signature.split('\n')[0];
        if (firstLine === '-----BEGIN SSH SIGNATURE-----') {
            const result = await exec('ssh-keygen', ['-Y', 'check-novalidate', '-n', 'git', '-s', signatureFile], {
                input: payload,
            });
            key = sshKey(result.stdout);
        } else if (firstLine === '-----BEGIN PGP SIGNATURE-----') {
            if (gpgPublicKeys.trim() === '') {
                throw new Error(`${tag} has a GPG signature, and RELEASE_SIGNING_GPG_KEYS is empty.`);
            }
            const env = { ...io.env, GNUPGHOME: join(directory, 'gnupg') };
            await mkdir(env.GNUPGHOME, { mode: 0o700 });
            // A key that does not import fails the verification below.
            await exec('gpg', ['--batch', '--quiet', '--import'], { input: gpgPublicKeys, env });
            const result = await exec(
                'gpg',
                ['--batch', '--trust-model', 'always', '--status-fd', '1', '--verify', signatureFile, payloadFile],
                { env },
            );
            ({ key, primary } = gpgKeys(result.code, result.stdout));
        }
    } finally {
        await rm(directory, { recursive: true, force: true });
    }
    if (key === '') {
        throw new Error(`The signature of ${tag} does not verify with a pinned key.`);
    }
    if (!pinned.includes(key) && !(primary !== '' && pinned.includes(primary))) {
        throw new Error(`${tag} is signed with ${key}, which is not in RELEASE_SIGNING_KEYS.`);
    }
    if (object.object.type !== 'commit') {
        throw new Error(`${tag} does not point to a commit.`);
    }
    /** @type {string} */
    const sha = object.object.sha;
    // The signature covers the tag object, so its name and its commit must be the ones that started this run.
    if (object.tag !== tag) {
        throw new Error(`The tag object of ${tag} has the name ${object.tag}.`);
    }
    if (sha !== commit) {
        throw new Error(`${tag} points to ${sha}, and this run started for ${commit}.`);
    }

    // Publish only commits that are on `main` or on the backport branch of this version.
    // The `npm` job selects the dist-tag from the branch and the dist-tags on npm.
    // Only a 404 of the backport branch means that the branch does not exist. Any other error stops the job.
    // Thus, a failed `main` comparison cannot classify a commit on `main` as a backport.
    let onBranch = '';
    for (const branch of ['main', backport]) {
        /** @type {string} */
        let status;
        try {
            status = (await github.get(`/repos/${repository}/compare/${branch}...${sha}`)).status;
        } catch (error) {
            if (branch !== 'main' && error instanceof GitHubError && error.status === 404) {
                break;
            }
            throw new Error(`GitHub cannot compare ${branch} with ${sha}: ${error.message}`, { cause: error });
        }
        if (status === 'identical' || status === 'behind') {
            onBranch = branch;
            break;
        }
    }
    if (onBranch === '') {
        throw new Error(`${tag} points to ${sha}, which is not on main or ${backport}.`);
    }

    const manifest = parseJson(await github.file(repository, 'package.json', sha));
    if (manifest.version !== version) {
        throw new Error(`package.json has version ${manifest.version}, not ${version}.`);
    }
    // Fail before publishing when the changelog has no section for this version.
    if (changelogSection(await github.file(repository, 'CHANGELOG.adoc', sha), version) === '') {
        throw new Error(`CHANGELOG.adoc has no == v${version} section.`);
    }

    io.output('sha', sha);
    io.output('name', manifest.name);
    io.output('version', version);
    io.output('branch', onBranch);
    io.output('major', major);
    io.output('minor', minor);
    io.info(
        `${tag} is signed with ${key}, points to ${sha} on ${onBranch}, and publishes ${manifest.name}@${version}.`,
    );
}

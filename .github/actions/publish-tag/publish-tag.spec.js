import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, before, describe, it } from 'node:test';

import { exec } from '../lib/exec.js';
import { fakeGitHub, fakeIo, httpError } from '../lib/testing.js';
import { changelogSection, gpgKeys, pinnedKeys, publishTag, sshKey } from './publish-tag.js';

const sha = 'c0ffee0000000000000000000000000000000000';
const payload = `object ${sha}\ntype commit\ntag v1.2.3\ntagger Maintainer <m@example.test> 1764547200 +0000\n\nPublish v1.2.3\n`;

/** @type {string} */
let temp;
/** An SSH key and a signature of the payload with it. */
const ssh = { fingerprint: '', signature: '' };
/** A GPG key and a signature of the payload with it. */
const gpg = { fingerprint: '', publicKey: '', signature: '' };

before(async () => {
    temp = await mkdtemp(join(tmpdir(), 'publish-tag-spec-'));
    const keyFile = join(temp, 'key');
    await exec('ssh-keygen', ['-q', '-t', 'ed25519', '-N', '', '-C', 'test', '-f', keyFile]);
    ssh.fingerprint = (await exec('ssh-keygen', ['-l', '-E', 'sha256', '-f', `${keyFile}.pub`])).stdout.split(' ')[1];
    ssh.signature = (
        await exec('ssh-keygen', ['-Y', 'sign', '-n', 'git', '-f', keyFile], { input: payload })
    ).stdout.trimEnd();

    const env = { ...process.env, GNUPGHOME: join(temp, 'gnupg') };
    await exec('mkdir', ['-m', '700', env.GNUPGHOME]);
    await exec(
        'gpg',
        ['--batch', '--passphrase', '', '--quick-gen-key', 'Test <test@example.test>', 'ed25519', 'sign', 'never'],
        { env },
    );
    const colons = (await exec('gpg', ['--batch', '--with-colons', '--list-keys'], { env })).stdout;
    gpg.fingerprint = /^fpr:+(?<fpr>[0-9A-F]+):/mu.exec(colons)?.groups?.fpr ?? '';
    gpg.publicKey = (await exec('gpg', ['--batch', '--armor', '--export'], { env })).stdout;
    const payloadFile = join(temp, 'payload');
    await writeFile(payloadFile, payload);
    await exec('gpg', ['--batch', '--armor', '--detach-sign', '--output', join(temp, 'payload.asc'), payloadFile], {
        env,
    });
    gpg.signature = (await readFile(join(temp, 'payload.asc'), 'utf8')).trimEnd();
});

after(async () => {
    await exec('gpgconf', ['--kill', 'gpg-agent'], { env: { ...process.env, GNUPGHOME: join(temp, 'gnupg') } });
    await rm(temp, { recursive: true, force: true });
});

/**
 * The routes of a valid tag, with changes.
 * @param {Record<string, any>} [routes]
 * @param {string} [signature]
 */
function routes(routes = {}, signature = ssh.signature) {
    // The raw media type of the contents API answers with the text of the file.
    const file = (/** @type {string} */ text) => text;
    return {
        'GET /repos/o/r/git/ref/tags/v1.2.3': { object: { type: 'tag', sha: 'tagobject' } },
        'GET /repos/o/r/git/tags/tagobject': {
            tag: 'v1.2.3',
            object: { type: 'commit', sha },
            verification: { verified: true, reason: 'valid', signature, payload },
        },
        [`GET /repos/o/r/compare/main...${sha}`]: { status: 'behind' },
        // A byte order mark, which jq read.
        [`GET /repos/o/r/contents/package.json?ref=${sha}`]: file(
            '\uFEFF{"name":"@perfective/build","version":"1.2.3"}',
        ),
        [`GET /repos/o/r/contents/CHANGELOG.adoc?ref=${sha}`]: file(
            '= Changelog\n\n== v1.2.3\n\n* Change.\n\n== v1.2.2\n\n* Old.\n',
        ),
        ...routes,
    };
}

/**
 * @param {Record<string, string>} [inputs]
 * @param {Record<string, any>} [extra] More routes.
 * @param {string} [signature]
 * @param {import('../lib/exec.js').Exec} [run]
 */
async function check(inputs = {}, extra = {}, signature = ssh.signature, run = exec) {
    const io = fakeIo(
        {
            'token': 'job',
            'repository': 'o/r',
            'tag': 'v1.2.3',
            'commit': sha,
            'signing-keys': `other\n ${ssh.fingerprint} \n`,
            ...inputs,
        },
        { PATH: process.env.PATH ?? '' },
    );
    const github = fakeGitHub(routes(extra, signature));
    await publishTag(io, { client: () => github, exec: run, temp });
    return io;
}

describe('pinnedKeys', () => {
    it('reads one key on each line without spaces', () => {
        assert.deepEqual(pinnedKeys(' SHA256:a b \r\n\n\tABC\n'), ['SHA256:ab', 'ABC']);
        assert.deepEqual(pinnedKeys(' \n'), []);
    });
});

describe('sshKey', () => {
    it('reads the key of a good signature', () => {
        assert.equal(sshKey('Good "git" signature with ED25519 key SHA256:abc/def+1'), 'SHA256:abc/def+1');
        assert.equal(sshKey('Could not verify signature.'), '');
    });
});

describe('gpgKeys', () => {
    const good = '[GNUPG:] GOODSIG 1 Test\n[GNUPG:] VALIDSIG abcd 2026-12-01 1 0 4 0 22 8 00 ef01\n';

    it('reads the signing key and the primary key of a good signature', () => {
        assert.deepEqual(gpgKeys(0, good), { key: 'ABCD', primary: 'EF01' });
    });

    it('rejects a failed, bad, expired, or revoked signature', () => {
        assert.deepEqual(gpgKeys(1, good), { key: '', primary: '' });
        assert.deepEqual(gpgKeys(0, '[GNUPG:] VALIDSIG abcd\n'), { key: '', primary: '' });
        for (const status of ['BADSIG', 'ERRSIG', 'EXPSIG', 'EXPKEYSIG', 'REVKEYSIG']) {
            assert.deepEqual(gpgKeys(0, `${good}[GNUPG:] ${status} 1\n`), { key: '', primary: '' }, status);
        }
    });

    it('returns empty keys without VALIDSIG fields', () => {
        assert.deepEqual(gpgKeys(0, '[GNUPG:] GOODSIG 1 Test\n'), { key: '', primary: '' });
        assert.deepEqual(gpgKeys(0, '[GNUPG:] GOODSIG 1 Test\n[GNUPG:] VALIDSIG abcd\n'), { key: 'ABCD', primary: '' });
    });
});

describe('changelogSection', () => {
    it('reads the section of a version without blank lines around it', () => {
        assert.equal(
            changelogSection('== v1.0.0\n\n\n* A.\n\n=== Details\n\n* B.\n\n\n== v0.9.0\n* C.', '1.0.0'),
            '* A.\n\n=== Details\n\n* B.',
        );
        assert.equal(changelogSection('== v1.0.0\n* Last.\n', '1.0.0'), '* Last.');
    });

    it('skips a repeated heading of the version, as the awk script of the shell did', () => {
        assert.equal(
            changelogSection('== v1.0.0\n\n== v1.0.0\n\n* A.\n== v1.0.0\n* B.\n== v0.9.0\n* C.', '1.0.0'),
            '* A.\n* B.',
        );
    });

    it('returns an empty text for a missing or empty section', () => {
        assert.equal(changelogSection('== v1.0.0\n* A.', '2.0.0'), '');
        assert.equal(changelogSection('== v1.0.0\n\n== v0.9.0', '1.0.0'), '');
    });
});

describe('publishTag', () => {
    it('verifies an SSH-signed tag on main and sets the outputs', async () => {
        const io = await check();

        assert.deepEqual(io.outputs, {
            sha,
            name: '@perfective/build',
            version: '1.2.3',
            branch: 'main',
            major: '1',
            minor: '2',
        });
        assert.deepEqual(await readdir(temp).then(files => files.filter(file => file.startsWith('publish-tag-'))), []);
    });

    it('verifies a GPG-signed tag by its signing key or its primary key', async () => {
        const io = await check({ 'signing-keys': gpg.fingerprint, 'gpg-keys': gpg.publicKey }, {}, gpg.signature);

        assert.equal(io.outputs.branch, 'main');
    });

    it('accepts the primary key of a GPG signature', async () => {
        /** @type {import('../lib/exec.js').Exec} */
        const fake = async (command, args) => ({
            code: 0,
            stdout: args.includes('--verify')
                ? '[GNUPG:] GOODSIG 1\n[GNUPG:] VALIDSIG sub 1 2 3 4 5 6 7 8 primary\n'
                : '',
            stderr: '',
        });

        const io = await check({ 'signing-keys': 'PRIMARY', 'gpg-keys': 'key' }, {}, gpg.signature, fake);

        assert.equal(io.outputs.sha, sha);
    });

    it('verifies a commit on the backport branch', async () => {
        const io = await check(
            {},
            {
                [`GET /repos/o/r/compare/main...${sha}`]: { status: 'diverged' },
                [`GET /repos/o/r/compare/v1.2.x...${sha}`]: { status: 'identical' },
            },
        );

        assert.equal(io.outputs.branch, 'v1.2.x');
    });

    it('rejects a tag that is not a version', async () => {
        for (const tag of ['1.2.3', 'v1.2', 'v1.2.3+build', 'v1.2.3-']) {
            await assert.rejects(check({ tag }), { message: `${tag} is not a vX.Y.Z or vX.Y.Z-<prerelease> tag.` });
        }
    });

    it('rejects a lightweight tag and a signature that GitHub does not verify', async () => {
        await assert.rejects(check({}, { 'GET /repos/o/r/git/ref/tags/v1.2.3': { object: { type: 'commit', sha } } }), {
            message: 'v1.2.3 is a lightweight tag. Push a signed annotated tag: git tag -s v1.2.3.',
        });
        await assert.rejects(
            check(
                {},
                { 'GET /repos/o/r/git/tags/tagobject': { verification: { verified: false, reason: 'unsigned' } } },
            ),
            {
                message: 'GitHub does not verify the signature of v1.2.3: unsigned.',
            },
        );
        await assert.rejects(check({}, { 'GET /repos/o/r/git/tags/tagobject': {} }), {
            message: 'GitHub does not verify the signature of v1.2.3: undefined.',
        });
    });

    it('rejects a tag without pinned keys', async () => {
        await assert.rejects(check({ 'signing-keys': ' \n ' }), {
            message: 'The RELEASE_SIGNING_KEYS repository variable is empty.',
        });
    });

    it('rejects a GPG signature without the public keys', async () => {
        await assert.rejects(check({ 'signing-keys': gpg.fingerprint, 'gpg-keys': ' ' }, {}, gpg.signature), {
            message: 'v1.2.3 has a GPG signature, and RELEASE_SIGNING_GPG_KEYS is empty.',
        });
    });

    it('rejects a signature that does not verify', async () => {
        const tampered = {
            'GET /repos/o/r/git/tags/tagobject': {
                tag: 'v1.2.3',
                object: { type: 'commit', sha },
                verification: { verified: true, signature: ssh.signature, payload: `${payload}changed\n` },
            },
        };
        await assert.rejects(check({}, tampered), {
            message: 'The signature of v1.2.3 does not verify with a pinned key.',
        });
        await assert.rejects(check({}, {}, 'not a signature'), {
            message: 'The signature of v1.2.3 does not verify with a pinned key.',
        });
        const empty = { 'GET /repos/o/r/git/tags/tagobject': { verification: { verified: true } } };
        await assert.rejects(check({}, empty), {
            message: 'The signature of v1.2.3 does not verify with a pinned key.',
        });
    });

    it('rejects a key that is not pinned', async () => {
        await assert.rejects(check({ 'signing-keys': 'SHA256:other' }), {
            message: `v1.2.3 is signed with ${ssh.fingerprint}, which is not in RELEASE_SIGNING_KEYS.`,
        });
    });

    it('rejects a tag object that does not match the run', async () => {
        const object = (/** @type {Record<string, any>} */ changes) => ({
            'GET /repos/o/r/git/tags/tagobject': {
                tag: 'v1.2.3',
                object: { type: 'commit', sha },
                verification: { verified: true, signature: ssh.signature, payload },
                ...changes,
            },
        });
        await assert.rejects(check({}, object({ object: { type: 'tree', sha } })), {
            message: 'v1.2.3 does not point to a commit.',
        });
        await assert.rejects(check({}, object({ tag: 'v9.9.9' })), {
            message: 'The tag object of v1.2.3 has the name v9.9.9.',
        });
        await assert.rejects(check({ commit: 'other' }), {
            message: `v1.2.3 points to ${sha}, and this run started for other.`,
        });
    });

    it('rejects a commit that is not on main or the backport branch', async () => {
        await assert.rejects(
            check(
                {},
                {
                    [`GET /repos/o/r/compare/main...${sha}`]: { status: 'ahead' },
                    [`GET /repos/o/r/compare/v1.2.x...${sha}`]: () => httpError(404),
                },
            ),
            { message: `v1.2.3 points to ${sha}, which is not on main or v1.2.x.` },
        );
        await assert.rejects(
            check(
                {},
                {
                    [`GET /repos/o/r/compare/main...${sha}`]: { status: 'ahead' },
                    [`GET /repos/o/r/compare/v1.2.x...${sha}`]: { status: 'ahead' },
                },
            ),
            { message: `v1.2.3 points to ${sha}, which is not on main or v1.2.x.` },
        );
    });

    it('fails when a comparison fails, except a missing backport branch', async () => {
        await assert.rejects(
            check({}, { [`GET /repos/o/r/compare/main...${sha}`]: () => httpError(404, 'Not Found') }),
            {
                message: `GitHub cannot compare main with ${sha}: GET /fake failed with HTTP 404: Not Found`,
            },
        );
        await assert.rejects(
            check(
                {},
                {
                    [`GET /repos/o/r/compare/main...${sha}`]: { status: 'diverged' },
                    [`GET /repos/o/r/compare/v1.2.x...${sha}`]: () => httpError(500, 'Error'),
                },
            ),
            { message: `GitHub cannot compare v1.2.x with ${sha}: GET /fake failed with HTTP 500: Error` },
        );
        await assert.rejects(
            check(
                {},
                {
                    [`GET /repos/o/r/compare/main...${sha}`]: { status: 'diverged' },
                    [`GET /repos/o/r/compare/v1.2.x...${sha}`]: () => {
                        throw new Error('network');
                    },
                },
            ),
            { message: `GitHub cannot compare v1.2.x with ${sha}: network` },
        );
    });

    it('rejects another package version and a missing changelog section', async () => {
        // The raw media type of the contents API answers with the text of the file.
        const file = (/** @type {string} */ text) => text;
        await assert.rejects(
            check({}, { [`GET /repos/o/r/contents/package.json?ref=${sha}`]: file('{"name":"x","version":"1.2.2"}') }),
            {
                message: 'package.json has version 1.2.2, not 1.2.3.',
            },
        );
        await assert.rejects(
            check({}, { [`GET /repos/o/r/contents/CHANGELOG.adoc?ref=${sha}`]: file('== v1.2.2\n') }),
            {
                message: 'CHANGELOG.adoc has no == v1.2.3 section.',
            },
        );
    });
});

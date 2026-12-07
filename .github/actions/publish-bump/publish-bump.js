// Publish PR: the mechanical part of the Publish commit, and the description of the run for the prompt.
// Claude writes the changelog, READMEs, and roadmap.
// An existing branch already has the version, unless it stopped before the Publish commit.
// `npm version` sets the version in `package.json` and `package-lock.json` and changes nothing else,
// so the Publish commit ships the lockfile that was reviewed on `main`.
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';

import { parseJson } from '../lib/json.js';
import { isolatedEnv } from '../lib/npm.js';

/**
 * The description of the run. It goes into the prompt as a step output:
 * an expression in the prompt is not evaluated again.
 * @param {{ version: string, bumped: boolean, resume: boolean, event: string, author: string, body: string }} run
 * @returns {string}
 */
export function describeRun({ version, bumped, resume, event, author, body }) {
    const lines = bumped
        ? [
              `The workflow set the version in \`package.json\` and \`package-lock.json\` to \`${version}\``,
              'with `npm version`, and it changed nothing else in those files.',
              'Leave those edits as they are, and include both files in the commit.',
          ]
        : [
              `\`package.json\` on this branch is already \`${version}\`.`,
              'Do not change `package.json` or `package-lock.json`.',
          ];
    lines.push(
        '',
        resume
            ? 'The branch already exists: this run continues the same Publish PR. Do not start over.'
            : 'The branch does not exist yet: the first commit creates it from `main`.',
    );
    if (event !== 'issues') {
        lines.push(
            '',
            `The maintainer @${author} asked on the Publish PR (this request defines the task):`,
            '',
            '~~~~text',
            body,
            '~~~~',
        );
    }
    return lines.join('\n');
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {import('../lib/exec.js').Exec} dependencies.exec
 * @param {string} dependencies.cwd The checkout.
 */
export async function publishBump(io, { exec, cwd }) {
    const version = io.required('version');
    const manifest = parseJson(await readFile(join(cwd, 'package.json'), 'utf8'));
    const bumped = manifest.version !== version;
    if (bumped) {
        const result = await exec('npm', ['version', version, '--no-git-tag-version'], {
            cwd,
            env: isolatedEnv(io.env),
            stream: true,
        });
        if (result.code !== 0) {
            throw new Error(`npm version ${version} exited ${result.code}.`);
        }
    }
    // The first release of a repository has no tag: `last-tag` is empty, and the run goes on.
    const describe = await exec('git', ['describe', '--tags', '--abbrev=0'], { cwd });
    if (describe.code !== 0) {
        io.info(`No tag before this release: git describe exited ${describe.code}: ${describe.stderr.trim()}`);
    }
    io.output('bumped', String(bumped));
    io.output('last-tag', describe.code === 0 ? describe.stdout.trim() : '');
    io.output(
        'text',
        describeRun({
            version,
            bumped,
            resume: io.input('resume') === 'true',
            event: io.required('event'),
            author: io.input('author'),
            // The comment is not trimmed: it goes into the prompt as the maintainer wrote it.
            body: io.env['INPUT_BODY'] ?? '',
        }),
    );
}

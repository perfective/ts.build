// Put the default-branch copies of `.claude` and `.mcp.json` back after the install,
// so the PR checkout cannot change Claude's project settings.
import { rm } from 'node:fs/promises';
import { join } from 'node:path';

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {import('../lib/exec.js').Exec} dependencies.exec
 * @param {string} dependencies.cwd The checkout.
 */
export async function claudeSettings(io, { exec, cwd }) {
    const base = io.required('base');
    // Git over HTTPS on GitHub takes the token as basic auth; it rejects a bearer header.
    const auth = Buffer.from(`x-access-token:${io.required('token')}`).toString('base64');
    io.mask(auth);
    /**
     * @param {string} command
     * @param {string[]} args
     * @param {string[]} [options] The options of git before the command.
     */
    const git = async (command, args, options = []) => {
        const result = await exec('git', [...options, command, ...args], { cwd });
        if (result.code !== 0) {
            throw new Error(`git ${command} exited ${result.code}: ${result.stderr.trim()}`);
        }
        return result.stdout;
    };
    await git(
        'fetch',
        ['--no-tags', '--depth=1', 'origin', `+refs/heads/${base}:refs/remotes/origin/${base}`],
        ['-c', `http.extraheader=AUTHORIZATION: basic ${auth}`],
    );
    // As `rm -rf`: either path can be a file or a directory in the PR checkout.
    await rm(join(cwd, '.claude'), { recursive: true, force: true });
    await rm(join(cwd, '.mcp.json'), { recursive: true, force: true });
    const paths = (await git('ls-tree', ['-r', '--name-only', `origin/${base}`]))
        .split('\n')
        .filter(path => path.startsWith('.claude/') || path === '.mcp.json');
    if (paths.length > 0) {
        await git('checkout', [`origin/${base}`, '--', ...paths]);
    }
}

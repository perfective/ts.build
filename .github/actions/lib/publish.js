// The checks that the Publish PR workflow and the Issue Queue share.
import { GitHubError } from './github.js';

/** A version: `X.Y.Z` or `X.Y.Z-<prerelease>`. */
export const versionPattern = /^[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?$/u;

/**
 * Whether the user has write access to the repository.
 * A 404 means that the user is not a user of this repository. Any other error throws,
 * so a request does not end behind a green run.
 * @param {import('./github.js').GitHub} github
 * @param {string} repository
 * @param {string} user
 * @returns {Promise<boolean>}
 */
export async function hasWriteAccess(github, repository, user) {
    /** @type {string} */
    let permission;
    try {
        permission = (await github.get(`/repos/${repository}/collaborators/${user}/permission`)).permission;
    } catch (error) {
        if (error instanceof GitHubError && error.status === 404) {
            return false;
        }
        throw new Error(`Could not read the permission of ${user}: ${error.message}`, { cause: error });
    }
    return ['admin', 'maintain', 'write'].includes(permission);
}

/**
 * Whether a ref exists. Only a confirmed 404 means that it does not:
 * any other failure throws, because a missed tag or branch would start a second release.
 * @param {import('./github.js').GitHub} github
 * @param {string} repository
 * @param {string} ref For example, `tags/v1.0.0` or `heads/main`.
 * @returns {Promise<boolean>}
 */
export async function refExists(github, repository, ref) {
    try {
        await github.get(`/repos/${repository}/git/ref/${ref}`);
        return true;
    } catch (error) {
        if (error instanceof GitHubError && error.status === 404) {
            return false;
        }
        throw new Error(`Could not read the ${ref} ref: ${error.message}`, { cause: error });
    }
}

/**
 * The backport branch of a version: a Publish PR goes into `main` or into the backport branch of its minor version.
 * @param {string} version
 * @returns {string}
 */
export function backportBranch(version) {
    const [major, minor] = version.split('.');
    return `v${major}.${minor}.x`;
}

/**
 * The open or merged PRs from the Publish branch in this repository, into any base, by number.
 * The owner-qualified head filters on the server, and all the pages are read.
 * @param {import('./github.js').GitHub} github
 * @param {string} repository
 * @param {string} branch
 * @param {'open' | 'merged'} state
 * @returns {Promise<{ number: number, base: string, url: string }[]>}
 */
export async function publishPrs(github, repository, branch, state) {
    const owner = repository.split('/')[0];
    const query = new URLSearchParams({
        state: state === 'open' ? 'open' : 'closed',
        head: `${owner}:${branch}`,
        per_page: '100',
    });
    const pulls = await github.paginate(`/repos/${repository}/pulls?${query}`);
    return pulls
        .filter(pull => pull.head.repo?.full_name === repository && pull.head.ref === branch)
        .filter(pull => state === 'open' || pull.merged_at !== null)
        .map(pull => ({ number: pull.number, base: pull.base.ref, url: pull.html_url }))
        .sort((a, b) => a.number - b.number);
}

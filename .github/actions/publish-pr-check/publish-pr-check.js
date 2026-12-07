// Publish PR: check the result of the Claude step.
// A run passes only when Claude succeeded and the Publish PR is open.
// Otherwise it comments on the release issue or the PR with the reason and how to retry, and fails.
import { publishPrs } from '../lib/publish.js';

/**
 * The open Publish PR: the PR that the state step selected, or else the only open PR from the branch.
 * Either PR must go into `main` or the backport branch.
 * @param {import('../lib/github.js').GitHub} github
 * @param {{ repository: string, selected: string, branch: string, backport: string }} run
 * @returns {Promise<string>} The URL of the open PR, or an empty string.
 */
async function openPr(github, { repository, selected, branch, backport }) {
    if (selected === '') {
        const open = await publishPrs(github, repository, branch, 'open');
        return open.length === 1 && ['main', backport].includes(open[0].base) ? open[0].url : '';
    }
    const pull = await github.get(`/repos/${repository}/pulls/${selected}`);
    // A merge while the job ran is final: a retry stops on the merged PR, and the next step is the tag.
    if (pull.merged_at !== null) {
        throw new Error(`PR #${selected} was merged while the job ran. Check that it has every fix.`);
    }
    if (pull.state !== 'open') {
        return '';
    }
    // An open PR that was retargeted while the job ran is not a missing PR: the retry comment would not apply to it.
    if (pull.base.ref !== 'main' && pull.base.ref !== backport) {
        throw new Error(`PR #${selected} now goes into ${pull.base.ref}, not into main or ${backport}.`);
    }
    return pull.html_url;
}

/**
 * The status line, the log hint, and the error of a run without the Publish PR or without Claude.
 * @param {{ claude: boolean, step: string, conclusion: string, version: string, runUrl: string, branch: string }} run
 * @returns {{ status: string, check: string, error: string }}
 */
export function failure({ claude, step, conclusion, version, runUrl, branch }) {
    if (claude) {
        return {
            status: `The Publish PR for v${version} is not open (${runUrl}).`,
            check: 'Check the Claude step in the log.',
            error: `No open Publish PR from ${branch}.`,
        };
    }
    if (step === 'skipped') {
        // An earlier step failed, so the Claude step did not start, and its log is empty.
        return {
            status: `Claude did not run for the Publish PR of v${version} (${runUrl}).`,
            check: 'Check the failed step in the log.',
            error: 'Claude did not run: an earlier step failed.',
        };
    }
    if (step === 'success' && conclusion === '') {
        // The action skipped Claude and reported success.
        return {
            status: `Claude did not run for the Publish PR of v${version} (${runUrl}).`,
            check: 'Check the Claude step in the log.',
            error: 'Claude did not run: the Claude step succeeded without a conclusion.',
        };
    }
    // The step failed before Claude started (for example, in the token setup), or Claude failed.
    // The action sets no `conclusion` in either case.
    return {
        status: `The Claude step failed for the Publish PR of v${version} (${runUrl}).`,
        check: 'Check the Claude step in the log.',
        error: `The Claude step did not succeed (Claude step: ${step}, conclusion: ${conclusion === '' ? 'none' : conclusion}).`,
    };
}

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 */
export async function publishPrCheck(io, { client }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const branch = io.required('branch');
    const step = io.input('claude-step');
    const conclusion = io.input('claude-conclusion');
    const pr = await openPr(github, {
        repository,
        selected: io.input('selected'),
        branch,
        backport: io.required('backport'),
    });
    // The action sets `conclusion` only when Claude ran and succeeded.
    const claude = step === 'success' && conclusion === 'success';
    if (pr !== '' && claude) {
        io.notice(`Publish PR: ${pr}`);
        return;
    }
    if (pr === '') {
        // A Publish PR that was opened and merged in this run is final too:
        // a retry stops on the merged PR, so the job does not post the retry comment.
        const [merged] = await publishPrs(github, repository, branch, 'merged');
        if (merged !== undefined) {
            throw new Error(`PR #${merged.number} was merged while the job ran. Check that it has every fix.`);
        }
    }
    const { status, check, error } = failure({
        claude,
        step,
        conclusion,
        version: io.required('version'),
        runUrl: io.required('run-url'),
        branch,
    });
    let comment = status;
    let retry = 'To retry, remove and add the `claude` label on the release issue.';
    // A failed Claude step can commit to the open PR, or open it, before it fails.
    if (pr !== '') {
        comment = `${comment} The open Publish PR ${pr} may not have the full result of this run.`;
        retry = `${retry} You can also repeat the request on that PR.`;
    }
    retry = `${retry} The run continues on the \`${branch}\` branch if it exists.`;
    await github.post(`/repos/${repository}/issues/${io.required('number')}/comments`, {
        body: `${comment}\n\n${check}\n${retry}`,
    });
    throw new Error(error);
}

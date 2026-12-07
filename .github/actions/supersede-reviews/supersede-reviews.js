// Dependency Review: a newer review replaces the older ones. The review job waits in the `claude-<number>` queue
// (`queue: max`), and GitHub does not allow `cancel-in-progress: true` with `queue: max`.
// Thus, this action, outside the lock, cancels the other unfinished Dependency Review runs of the PR first.

/** The cancel attempts of one run. */
export const attempts = 3;
/** The delay after a refused cancel, in milliseconds. */
export const interval = 10_000;

/**
 * @param {ReturnType<typeof import('../lib/core.js').createIo>} io
 * @param {object} dependencies
 * @param {(token: string) => import('../lib/github.js').GitHub} dependencies.client
 * @param {(milliseconds: number) => Promise<unknown>} dependencies.sleep
 */
export async function supersedeReviews(io, { client, sleep }) {
    const github = client(io.required('token'));
    const repository = io.required('repository');
    const branch = io.required('branch');
    const number = Number(io.required('number'));
    const runId = Number(io.required('run-id'));
    // In a called workflow, the run belongs to the caller. Each caller must be named `dependency-review.yaml`.
    const query = new URLSearchParams({ event: 'pull_request', branch, per_page: '100' });
    const pages = await github.pages(`/repos/${repository}/actions/workflows/dependency-review.yaml/runs?${query}`);
    // Only older runs: of two runs that start together, the newer one stays.
    // A run that only skipped its jobs is complete already, so it is not in the list.
    const runs = pages
        .flatMap(page => page.workflow_runs)
        .filter(
            run =>
                run.id < runId
                && run.status !== 'completed'
                && (run.pull_requests ?? []).some(pr => pr.number === number),
        )
        .map(run => run.id);

    // A run can finish between the list and the cancel: GitHub then refuses the cancel with a 409.
    // Any refused or failed cancel is checked: the job goes on only when that run is complete.
    // An older review that stays active could push a follow-up for the old dependency state.
    for (const id of runs) {
        let canceled = false;
        for (let attempt = 1; attempt <= attempts && !canceled; attempt++) {
            try {
                await github.post(`/repos/${repository}/actions/runs/${id}/cancel`);
                io.info(`Canceled the older review run ${id}.`);
                canceled = true;
                continue;
            } catch {
                // The status below decides.
            }
            const status = await github.get(`/repos/${repository}/actions/runs/${id}`).then(
                run => run.status,
                () => 'unknown',
            );
            if (status === 'completed') {
                io.info(`The older review run ${id} is complete.`);
                canceled = true;
                continue;
            }
            io.info(`Could not cancel run ${id} (status ${status}, attempt ${attempt}).`);
            await sleep(interval);
        }
        if (!canceled) {
            throw new Error(`The older review run ${id} is still active, and it could not be canceled.`);
        }
    }
}

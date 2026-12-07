// npm in the jobs that have `id-token: write`.

/**
 * The environment of npm: only `PATH`, `HOME`, `CI`, and `npm_config_ignore_scripts`.
 * The jobs have `id-token: write`, so the runner gives each step `ACTIONS_ID_TOKEN_REQUEST_URL`
 * and `ACTIONS_ID_TOKEN_REQUEST_TOKEN`, which can request an OIDC token and then the Claude App token.
 * The allowlist also drops `GITHUB_TOKEN`, `GH_TOKEN`, and any other variable of the runner.
 * @param {NodeJS.ProcessEnv} env
 * @returns {Record<string, string>}
 */
export function isolatedEnv(env) {
    return { PATH: env.PATH ?? '', HOME: env.HOME ?? '', CI: 'true', npm_config_ignore_scripts: 'true' };
}

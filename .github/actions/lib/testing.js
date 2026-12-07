// Test doubles for the action specs: the I/O of a run and the GitHub client.
import { createIo } from './core.js';
import { GitHubError, listItems } from './github.js';

/**
 * An I/O that records the log lines, the outputs, and the step summary.
 * @param {Record<string, string>} [inputs] The inputs by name.
 * @param {Record<string, string>} [env] Other environment variables.
 */
export function fakeIo(inputs = {}, env = {}) {
    /** @type {string[]} */
    const lines = [];
    /** @type {Record<string, string>} */
    const files = {};
    const variables = { GITHUB_OUTPUT: 'output', GITHUB_STEP_SUMMARY: 'summary', ...env };
    for (const [name, value] of Object.entries(inputs)) {
        variables[`INPUT_${name.toUpperCase()}`] = value;
    }
    const io = createIo({
        env: variables,
        write: line => lines.push(line),
        append: (file, text) => {
            files[file] = (files[file] ?? '') + text;
        },
    });
    return {
        ...io,
        lines,
        /** All log lines as one text. */
        get log() {
            return lines.join('\n');
        },
        get summaryText() {
            return files.summary ?? '';
        },
        /** The outputs, parsed from the output file. */
        get outputs() {
            /** @type {Record<string, string>} */
            const outputs = {};
            const pattern = /^(?<name>[^<\n]+)<<(?<delimiter>\S+)\n(?<value>[\s\S]*?)\n\k<delimiter>\n/gmu;
            for (const match of (files.output ?? '').matchAll(pattern)) {
                outputs[match.groups.name] = match.groups.value;
            }
            return outputs;
        },
    };
}

/**
 * Throws the error of a failed request.
 * @param {number} status
 * @param {string} [message]
 * @returns {never}
 */
export function httpError(status, message = 'Error') {
    throw new GitHubError('GET', '/fake', status, message);
}

/**
 * A GitHub client that answers from routes.
 * A route key is `METHOD /path`, and its value is the data or a function of the payload.
 * The GraphQL route `graphql` is a function of the query and the variables.
 * A request without a route fails the test.
 * @param {Record<string, any>} routes
 */
export function fakeGitHub(routes) {
    /** @type {{ method: string, path: string, payload?: unknown }[]} */
    const calls = [];

    /** @type {(method: string, path: string, payload?: unknown) => Promise<any>} */
    async function answer(method, path, payload) {
        calls.push(payload === undefined ? { method, path } : { method, path, payload });
        const key = `${method} ${path}`;
        if (!(key in routes)) {
            throw new Error(`Unexpected request: ${key}`);
        }
        const route = routes[key];
        return typeof route === 'function' ? route(payload) : structuredClone(route);
    }

    return {
        calls,
        /** The REST writes, as `METHOD /path`. */
        get writes() {
            return calls
                .filter(call => ['POST', 'PATCH', 'PUT', 'DELETE'].includes(call.method))
                .map(call => `${call.method} ${call.path}`);
        },
        /** @type {(method: string, path: string, payload?: unknown) => Promise<{ status: number, data: any, next: null }>} */
        request: async (method, path, payload) => ({
            status: 200,
            data: await answer(method, path, payload),
            next: null,
        }),
        /** @type {(path: string) => Promise<any>} */
        get: path => answer('GET', path),
        /** @type {(path: string, payload?: unknown) => Promise<any>} */
        post: (path, payload) => answer('POST', path, payload),
        /** @type {(path: string, payload?: unknown) => Promise<any>} */
        patch: (path, payload) => answer('PATCH', path, payload),
        /** @type {(path: string, payload?: unknown) => Promise<any>} */
        put: (path, payload) => answer('PUT', path, payload),
        /** @type {(path: string) => Promise<any>} */
        delete: path => answer('DELETE', path),
        /** A file route is the raw text of the file. */
        /** @type {(repository: string, path: string, ref: string) => Promise<string>} */
        file: (repository, path, ref) =>
            answer('GET', `/repos/${repository}/contents/${path}?ref=${encodeURIComponent(ref)}`),
        /** A download route is a Buffer. */
        /** @type {(path: string) => Promise<Buffer>} */
        download: path => answer('DOWNLOAD', path),
        /** A paginated route is a list of pages. */
        /** @type {(path: string) => Promise<any[]>} */
        pages: path => answer('PAGES', path),
        /**
         * Yields the pages of a paginated route. A page that is an `Error` throws when the caller reaches it.
         * @param {string} path
         * @returns {AsyncGenerator<any, void, undefined>}
         */
        async *iterate(path) {
            const key = `PAGES ${path}`;
            calls.push({ method: 'PAGES', path });
            if (!(key in routes)) {
                throw new Error(`Unexpected request: ${key}`);
            }
            for (const page of routes[key]) {
                if (page instanceof Error) {
                    throw page;
                }
                yield structuredClone(page);
            }
        },
        /** @type {(path: string) => Promise<any[]>} */
        paginate: async path => listItems(path, await answer('PAGES', path)),
        /** @type {(query: string, variables: Record<string, unknown>) => Promise<any>} */
        graphql: async (query, variables) => {
            calls.push({ method: 'GRAPHQL', path: '/graphql', payload: variables });
            return routes.graphql(query, variables);
        },
    };
}

/**
 * A PR of the REST API.
 * @param {number} number
 * @param {string} ref
 * @param {object} [options]
 * @param {string} [options.login]
 * @param {string | null} [options.repo]
 */
export function pull(number, ref, { login = 'claude[bot]', repo = 'o/r' } = {}) {
    return { number, user: { login }, head: { ref, repo: repo === null ? null : { full_name: repo } } };
}

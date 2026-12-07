// A small GitHub API client on the `fetch` of Node.js.
// Each failed request throws a `GitHubError` with the status and the path, so a step fails on a 403 or a rate limit.

export class GitHubError extends Error {
    /**
     * @param {string} method
     * @param {string} path
     * @param {number} status
     * @param {string} detail
     */
    constructor(method, path, status, detail) {
        super(`${method} ${path} failed with HTTP ${status}${detail === '' ? '' : `: ${detail}`}`);
        this.name = 'GitHubError';
        this.method = method;
        this.path = path;
        this.status = status;
    }
}

/**
 * The URL of the `next` relation in a `Link` header.
 * @param {string | null} link
 * @returns {string | null}
 */
export function nextLink(link) {
    const match = /<([^>]+)>;\s*rel="next"/u.exec(link ?? '');
    return match === null ? null : match[1];
}

/**
 * The body of a failed response: its JSON, or its text when it is not JSON.
 * @param {Response} response
 * @returns {Promise<unknown>}
 */
async function errorBody(response) {
    const text = await response.text();
    try {
        return JSON.parse(text);
    } catch {
        return text;
    }
}

/**
 * The JSON of a successful response, or null when it is empty.
 * A body that is not JSON throws, so a truncated page cannot look like an empty list.
 * @param {string} method
 * @param {string} path
 * @param {Response} response
 * @returns {Promise<unknown>}
 */
async function jsonBody(method, path, response) {
    const text = await response.text();
    if (text === '') {
        return null;
    }
    try {
        return JSON.parse(text);
    } catch (error) {
        throw new GitHubError(method, path, response.status, `the response is not JSON (${error.message})`);
    }
}

/**
 * Joins the pages of a list endpoint.
 * @param {string} path
 * @param {unknown[]} pages
 * @returns {any[]}
 */
export function listItems(path, pages) {
    if (!pages.every(page => Array.isArray(page))) {
        throw new GitHubError('GET', path, 200, 'a page of the list is not an array');
    }
    return pages.flat();
}

/**
 * @param {unknown} data
 * @returns {string}
 */
function detail(data) {
    if (data !== null && typeof data === 'object' && 'message' in data) {
        return String(data.message);
    }
    return typeof data === 'string' ? data.slice(0, 200) : '';
}

/**
 * @param {object} options
 * @param {string} options.token
 * @param {typeof fetch} [options.fetch]
 * @param {string} [options.apiUrl]
 */
export function createGitHub({ token, fetch = globalThis.fetch, apiUrl = 'https://api.github.com' }) {
    if (token === '') {
        throw new Error('The GitHub token is empty.');
    }

    /**
     * @param {string} method
     * @param {string} path A path from the API root, or a full URL from a `Link` header.
     * @param {unknown} [payload]
     * @returns {Promise<{ status: number, data: any, next: string | null }>}
     */
    async function request(method, path, payload) {
        const url = path.startsWith('https://') ? path : `${apiUrl}${path}`;
        /** @type {Record<string, string>} */
        const headers = {
            'accept': 'application/vnd.github+json',
            'authorization': `Bearer ${token}`,
            'user-agent': 'perfective-ts-build-actions',
            'x-github-api-version': '2022-11-28',
        };
        /** @type {RequestInit} */
        const init = { method, headers };
        if (payload !== undefined) {
            headers['content-type'] = 'application/json';
            init.body = JSON.stringify(payload);
        }
        const response = await fetch(url, init);
        if (!response.ok) {
            throw new GitHubError(method, path, response.status, detail(await errorBody(response)));
        }
        const data = await jsonBody(method, path, response);
        return { status: response.status, data, next: nextLink(response.headers.get('link')) };
    }

    return {
        request,
        /** @type {(path: string) => Promise<any>} */
        get: async path => (await request('GET', path)).data,
        /** @type {(path: string, payload?: unknown) => Promise<any>} */
        post: async (path, payload) => (await request('POST', path, payload)).data,
        /** @type {(path: string, payload?: unknown) => Promise<any>} */
        patch: async (path, payload) => (await request('PATCH', path, payload)).data,
        /** @type {(path: string, payload?: unknown) => Promise<any>} */
        put: async (path, payload) => (await request('PUT', path, payload)).data,
        /** @type {(path: string) => Promise<any>} */
        delete: async path => (await request('DELETE', path)).data,
        /**
         * Reads the pages in order, one request at a time, so a caller can stop before the last page.
         * @param {string} path
         * @returns {AsyncGenerator<any, void, undefined>}
         */
        async *iterate(path) {
            /** @type {string | null} */
            let next = path;
            while (next !== null) {
                const page = await request('GET', next);
                yield page.data;
                next = page.next;
            }
        },
        /**
         * Reads each page and returns the pages in order.
         * @param {string} path
         * @returns {Promise<any[]>}
         */
        async pages(path) {
            const pages = [];
            for await (const page of this.iterate(path)) {
                pages.push(page);
            }
            return pages;
        },
        /**
         * Reads each page of a list endpoint and joins the items.
         * A page that is not an array fails the read, as `jq` did: an object is never an item of the list.
         * Use `pages` or `iterate` for an endpoint whose pages are objects.
         * @param {string} path
         * @returns {Promise<any[]>}
         */
        async paginate(path) {
            return listItems(path, await this.pages(path));
        },
        /**
         * Reads a file of a repository at a ref, through the contents API.
         * The raw media type has no 1 MB limit: the JSON answer only has the Base64 content up to 1 MB.
         * @param {string} repository
         * @param {string} path
         * @param {string} ref
         * @returns {Promise<string>}
         */
        async file(repository, path, ref) {
            const filePath = `/repos/${repository}/contents/${path}?ref=${encodeURIComponent(ref)}`;
            const response = await fetch(`${apiUrl}${filePath}`, {
                headers: {
                    'accept': 'application/vnd.github.raw',
                    'authorization': `Bearer ${token}`,
                    'user-agent': 'perfective-ts-build-actions',
                    'x-github-api-version': '2022-11-28',
                },
            });
            if (!response.ok) {
                throw new GitHubError('GET', filePath, response.status, detail(await errorBody(response)));
            }
            return response.text();
        },
        /**
         * Downloads a binary response, for example an artifact archive.
         * A redirect to another host drops the authorization header.
         * @param {string} path
         * @returns {Promise<Buffer>}
         */
        async download(path) {
            const response = await fetch(`${apiUrl}${path}`, {
                headers: {
                    'authorization': `Bearer ${token}`,
                    'user-agent': 'perfective-ts-build-actions',
                    'x-github-api-version': '2022-11-28',
                },
            });
            if (!response.ok) {
                throw new GitHubError('GET', path, response.status, '');
            }
            return Buffer.from(await response.arrayBuffer());
        },
        /**
         * @param {string} query
         * @param {Record<string, unknown>} variables
         * @returns {Promise<any>} The `data` of the response.
         */
        async graphql(query, variables) {
            const { data } = await request('POST', '/graphql', { query, variables });
            if (Array.isArray(data.errors) && data.errors.length > 0) {
                const messages = data.errors.map(/** @param {{ message: string }} error */ error => error.message);
                throw new Error(`GraphQL: ${messages.join('; ')}`);
            }
            return data.data;
        },
    };
}

/** @typedef {ReturnType<typeof createGitHub>} GitHub */

/**
 * Splits `owner/name`.
 * @param {string} repository
 * @returns {{ owner: string, name: string }}
 */
export function splitRepository(repository) {
    const [owner, name, ...rest] = repository.split('/');
    if (owner === undefined || owner === '' || name === undefined || name === '' || rest.length > 0) {
        throw new Error(`"${repository}" is not an owner/name repository.`);
    }
    return { owner, name };
}

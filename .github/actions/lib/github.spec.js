import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { createGitHub, GitHubError, nextLink, splitRepository } from './github.js';

/**
 * A `fetch` that answers in order and records the requests.
 * @param {{ status?: number, body?: string, link?: string }[]} answers
 */
function fakeFetch(answers) {
    /** @type {{ url: string, init: RequestInit }[]} */
    const requests = [];
    /** @type {typeof fetch} */
    const fetch = async (url, init) => {
        requests.push({ url: String(url), init: /** @type {RequestInit} */ (init) });
        const answer = answers.shift() ?? { status: 500 };
        const headers = answer.link === undefined ? {} : { link: answer.link };
        return new Response(answer.body ?? null, { status: answer.status ?? 200, headers });
    };
    return { fetch, requests };
}

describe('nextLink', () => {
    it('finds the next page', () => {
        const link = '<https://api.github.com/x?page=2>; rel="next", <https://api.github.com/x?page=5>; rel="last"';

        assert.equal(nextLink(link), 'https://api.github.com/x?page=2');
    });

    it('returns null without a next page', () => {
        assert.equal(nextLink('<https://api.github.com/x?page=1>; rel="prev"'), null);
        assert.equal(nextLink(null), null);
    });
});

describe('splitRepository', () => {
    it('splits owner and name', () => {
        assert.deepEqual(splitRepository('perfective/ts.build'), { owner: 'perfective', name: 'ts.build' });
    });

    it('rejects other values', () => {
        for (const value of ['', 'perfective', '/name', 'owner/', 'a/b/c']) {
            assert.throws(() => splitRepository(value), { message: `"${value}" is not an owner/name repository.` });
        }
    });
});

describe('createGitHub', () => {
    it('requires a token', () => {
        assert.throws(() => createGitHub({ token: '' }), { message: 'The GitHub token is empty.' });
    });

    it('uses the global fetch by default', () => {
        assert.equal(typeof createGitHub({ token: 't' }).get, 'function');
    });

    it('sends authenticated JSON requests', async () => {
        const { fetch, requests } = fakeFetch([{ status: 201, body: '{"id":1}' }]);
        const github = createGitHub({ token: 'secret', fetch });

        assert.deepEqual(await github.post('/repos/o/r/issues/1/comments', { body: 'text' }), { id: 1 });
        assert.equal(requests[0].url, 'https://api.github.com/repos/o/r/issues/1/comments');
        assert.equal(requests[0].init.method, 'POST');
        assert.equal(requests[0].init.body, '{"body":"text"}');
        assert.deepEqual(requests[0].init.headers, {
            'accept': 'application/vnd.github+json',
            'authorization': 'Bearer secret',
            'content-type': 'application/json',
            'user-agent': 'perfective-ts-build-actions',
            'x-github-api-version': '2022-11-28',
        });
    });

    it('supports each method', async () => {
        const { fetch, requests } = fakeFetch([{ body: '[]' }, { body: '{}' }, { body: '{}' }, { status: 204 }]);
        const github = createGitHub({ token: 't', fetch, apiUrl: 'https://example.test' });

        assert.deepEqual(await github.get('/a'), []);
        assert.deepEqual(await github.patch('/b', {}), {});
        assert.deepEqual(await github.put('/c'), {});
        assert.equal(await github.delete('/d'), null);
        assert.deepEqual(
            requests.map(request => `${request.init.method} ${request.url}`),
            [
                'GET https://example.test/a',
                'PATCH https://example.test/b',
                'PUT https://example.test/c',
                'DELETE https://example.test/d',
            ],
        );
    });

    it('throws on a successful body that is not JSON', async () => {
        const { fetch } = fakeFetch([{ body: 'plain' }, { body: '[{"user":{"login":"a"}},{"us' }]);
        const github = createGitHub({ token: 't', fetch });

        await assert.rejects(github.get('/text'), error => {
            assert.ok(error instanceof GitHubError);
            assert.equal(error.status, 200);
            assert.match(error.message, /^GET \/text failed with HTTP 200: the response is not JSON \(/u);
            return true;
        });
        // A truncated page fails the read: it is never an item of the list.
        await assert.rejects(github.paginate('/comments'), /^GitHubError: GET \/comments failed with HTTP 200/u);
    });

    it('throws a GitHubError with the API message', async () => {
        const { fetch } = fakeFetch([{ status: 404, body: '{"message":"Not Found"}' }]);

        await assert.rejects(createGitHub({ token: 't', fetch }).get('/missing'), error => {
            assert.ok(error instanceof GitHubError);
            assert.equal(error.status, 404);
            assert.equal(error.method, 'GET');
            assert.equal(error.path, '/missing');
            assert.equal(error.message, 'GET /missing failed with HTTP 404: Not Found');
            return true;
        });
    });

    it('throws a GitHubError with a text or an empty body', async () => {
        const { fetch } = fakeFetch([
            { status: 502, body: 'Bad gateway' },
            { status: 403 },
            { status: 500, body: '[1]' },
        ]);
        const github = createGitHub({ token: 't', fetch });

        await assert.rejects(github.get('/a'), { message: 'GET /a failed with HTTP 502: Bad gateway' });
        await assert.rejects(github.get('/b'), { message: 'GET /b failed with HTTP 403' });
        await assert.rejects(github.get('/c'), { message: 'GET /c failed with HTTP 500' });
    });

    it('follows the next links', async () => {
        const { fetch, requests } = fakeFetch([
            { body: '[1,2]', link: '<https://api.github.com/list?page=2>; rel="next"' },
            { body: '[3]' },
        ]);
        const github = createGitHub({ token: 't', fetch });

        assert.deepEqual(await github.paginate('/list?per_page=100'), [1, 2, 3]);
        assert.deepEqual(
            requests.map(request => request.url),
            ['https://api.github.com/list?per_page=100', 'https://api.github.com/list?page=2'],
        );
    });

    it('fails a list read when a page is not an array', async () => {
        const { fetch } = fakeFetch([
            { body: '[1]', link: '<https://api.github.com/list?page=2>; rel="next"' },
            { body: '{"message":"unexpected"}' },
        ]);
        const github = createGitHub({ token: 't', fetch });

        await assert.rejects(github.paginate('/list?per_page=100'), error => {
            assert.ok(error instanceof GitHubError);
            assert.equal(
                error.message,
                'GET /list?per_page=100 failed with HTTP 200: a page of the list is not an array',
            );
            return true;
        });
    });

    it('requests a next page only when the caller reads it', async () => {
        const { fetch, requests } = fakeFetch([
            { body: '[1,2]', link: '<https://api.github.com/list?page=2>; rel="next"' },
            { status: 500 },
        ]);
        const github = createGitHub({ token: 't', fetch });

        for await (const page of github.iterate('/list')) {
            assert.deepEqual(page, [1, 2]);
            break;
        }
        assert.deepEqual(
            requests.map(request => request.url),
            ['https://api.github.com/list'],
        );
    });

    it('returns the pages of an object endpoint', async () => {
        const { fetch } = fakeFetch([
            { body: '{"files":[1]}', link: '<https://api.github.com/c?page=2>; rel="next"' },
            { body: '{"files":[2]}' },
        ]);

        assert.deepEqual(await createGitHub({ token: 't', fetch }).pages('/c'), [{ files: [1] }, { files: [2] }]);
    });

    it('returns the GraphQL data', async () => {
        const { fetch, requests } = fakeFetch([{ body: '{"data":{"viewer":{"login":"me"}}}' }]);

        assert.deepEqual(await createGitHub({ token: 't', fetch }).graphql('query { viewer { login } }', {}), {
            viewer: { login: 'me' },
        });
        assert.equal(requests[0].url, 'https://api.github.com/graphql');
        assert.equal(requests[0].init.body, '{"query":"query { viewer { login } }","variables":{}}');
    });

    it('throws the GraphQL errors', async () => {
        const { fetch } = fakeFetch([
            { body: '{"data":null,"errors":[{"message":"one"},{"message":"two"}]}' },
            { body: '{"data":{"a":1},"errors":[]}' },
        ]);
        const github = createGitHub({ token: 't', fetch });

        await assert.rejects(github.graphql('query', { n: 1 }), { message: 'GraphQL: one; two' });
        assert.deepEqual(await github.graphql('query', {}), { a: 1 });
    });

    it('reads a file as raw text through the contents API, also above 1 MB', async () => {
        const large = `= Changelog\n\n${'x'.repeat(2 * 1024 * 1024)}\n`;
        const { fetch, requests } = fakeFetch([
            { body: '{"name":"x"}\n' },
            { body: large },
            { status: 404, body: '{"message":"Not Found"}' },
        ]);
        const github = createGitHub({ token: 't', fetch });

        assert.equal(await github.file('o/r', 'package.json', 'refs/tags/v1'), '{"name":"x"}\n');
        assert.equal(requests[0].url, 'https://api.github.com/repos/o/r/contents/package.json?ref=refs%2Ftags%2Fv1');
        assert.deepEqual(requests[0].init.headers, {
            'accept': 'application/vnd.github.raw',
            'authorization': 'Bearer t',
            'user-agent': 'perfective-ts-build-actions',
            'x-github-api-version': '2022-11-28',
        });
        assert.equal(await github.file('o/r', 'CHANGELOG.adoc', 'abc'), large);
        await assert.rejects(github.file('o/r', 'missing.json', 'abc'), {
            name: 'GitHubError',
            status: 404,
        });
    });

    it('downloads a binary response', async () => {
        const { fetch, requests } = fakeFetch([{ body: 'PK\u0003\u0004' }, { status: 410 }]);
        const github = createGitHub({ token: 't', fetch });

        assert.deepEqual(await github.download('/repos/o/r/actions/artifacts/1/zip'), Buffer.from('PK\u0003\u0004'));
        assert.equal(requests[0].url, 'https://api.github.com/repos/o/r/actions/artifacts/1/zip');
        assert.equal(/** @type {any} */ (requests[0].init.headers).authorization, 'Bearer t');
        await assert.rejects(github.download('/gone'), { message: 'GET /gone failed with HTTP 410' });
    });
});

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { compare, compareBuild, gt, isPrerelease, lt, parse, rsort, sort } from './semver.js';

describe('parse', () => {
    it('reads the parts and the prerelease identifiers', () => {
        assert.deepEqual(parse('1.2.3'), { major: 1, minor: 2, patch: 3, prerelease: [], build: [] });
        assert.deepEqual(parse(' v0.24.0-rc.1+build.5 '), {
            major: 0,
            minor: 24,
            patch: 0,
            prerelease: ['rc', '1'],
            build: ['build', '5'],
        });
    });

    it('throws on an invalid version', () => {
        for (const version of ['1.2', '01.2.3', '1.2.3-01', '1.2.3-', 'latest', '']) {
            assert.throws(() => parse(version), { name: 'TypeError', message: `Invalid Version: ${version}` });
        }
    });

    it('throws on a number above the safe integers, as semver does', () => {
        assert.deepEqual(parse('9007199254740991.0.0').major, Number.MAX_SAFE_INTEGER);
        for (const [version, name] of [
            ['9007199254740993.0.0', 'major'],
            ['1.9007199254740992.0', 'minor'],
            ['1.2.9007199254740992', 'patch'],
        ]) {
            assert.throws(() => parse(version), { name: 'TypeError', message: `Invalid ${name} version` });
        }
    });

    it('throws on a version longer than 256 characters, as semver does', () => {
        const long = `1.2.3-${'a'.repeat(250)}`;
        assert.equal(parse(long).major, 1);
        assert.throws(() => parse(`${long}b`), { name: 'TypeError', message: 'version is longer than 256 characters' });
    });
});

describe('compare', () => {
    it('orders the SemVer 2.0.0 example', () => {
        const ordered = [
            '1.0.0-alpha',
            '1.0.0-alpha.1',
            '1.0.0-alpha.beta',
            '1.0.0-beta',
            '1.0.0-beta.2',
            '1.0.0-beta.11',
            '1.0.0-rc.1',
            '1.0.0',
            '1.0.1',
            '1.1.0',
            '2.0.0',
            '10.0.0',
        ];
        for (let index = 1; index < ordered.length; index++) {
            assert.equal(compare(ordered[index - 1], ordered[index]), -1, `${ordered[index - 1]} < ${ordered[index]}`);
            assert.equal(compare(ordered[index], ordered[index - 1]), 1, `${ordered[index]} > ${ordered[index - 1]}`);
        }
    });

    it('ignores build metadata', () => {
        assert.equal(compare('1.0.0+a', '1.0.0+b'), 0);
        assert.equal(compare('1.0.0-rc.1+a', '1.0.0-rc.1'), 0);
    });

    it('compares numbers, not strings', () => {
        assert.equal(gt('0.10.0', '0.9.9'), true);
        assert.equal(lt('1.0.0-2', '1.0.0-10'), true);
    });

    it('decides at the first prerelease identifiers that differ as text, as semver does', () => {
        // The results of `semver.compare` in npm: two numbers above the safe integers can be equal as numbers.
        for (const [a, b, expected] of /** @type {const} */ ([
            ['1.0.0-9007199254740992.2', '1.0.0-9007199254740993.1', 0],
            ['1.0.0-9007199254740993', '1.0.0-9007199254740992', 0],
            ['1.0.0-9007199254741000', '1.0.0-9007199254740993', 1],
            ['1.0.0-9007199254740991', '1.0.0-9007199254740992', -1],
            ['1.0.0-9007199254740992.a', '1.0.0-9007199254740992.b', -1],
            ['1.0.0-9007199254740992', '1.0.0-9007199254740992.1', -1],
            ['1.0.0-9007199254740993', '1.0.0-alpha', -1],
        ])) {
            assert.equal(compare(a, b), expected, `${a} ${b}`);
            assert.equal(compare(b, a), -expected || 0, `${b} ${a}`);
        }
        assert.equal(gt('1.0.0-9007199254740992.2', '1.0.0-9007199254740993.1'), false);
    });
});

describe('isPrerelease', () => {
    it('finds a prerelease', () => {
        assert.equal(isPrerelease('1.0.0-next.0'), true);
        assert.equal(isPrerelease('1.0.0'), false);
    });
});

describe('compareBuild', () => {
    it('orders by precedence and then by build metadata, as semver.compareBuild does', () => {
        assert.equal(compareBuild('1.0.0+z', '1.0.1'), -1);
        assert.equal(compareBuild('1.0.0', '1.0.0+a'), -1);
        assert.equal(compareBuild('1.0.0+a.1', '1.0.0+a'), 1);
        assert.equal(compareBuild('1.0.0+2', '1.0.0+10'), -1);
        assert.equal(compareBuild('1.0.0+1', '1.0.0+a'), -1);
        assert.equal(compareBuild('1.0.0+01', '1.0.0+1'), 0);
        assert.equal(compareBuild('1.0.0+a', '1.0.0+a'), 0);
    });
});

describe('sort and rsort', () => {
    it('return sorted copies', () => {
        const versions = ['0.10.0', '0.9.0', '1.0.0-rc.1', '1.0.0'];

        assert.deepEqual(sort(versions), ['0.9.0', '0.10.0', '1.0.0-rc.1', '1.0.0']);
        assert.deepEqual(rsort(versions), ['1.0.0', '1.0.0-rc.1', '0.10.0', '0.9.0']);
        assert.deepEqual(versions, ['0.10.0', '0.9.0', '1.0.0-rc.1', '1.0.0']);
    });

    // The expected orders are the results of the semver 7.8.5 that npm 11 bundles.
    it('order versions that differ only by build metadata, as semver.sort and semver.rsort do', () => {
        assert.deepEqual(sort(['1.0.0+ccc', '1.0.0+aaa', '1.0.0+bbb', '0.9.0']), [
            '0.9.0',
            '1.0.0+aaa',
            '1.0.0+bbb',
            '1.0.0+ccc',
        ]);
        assert.equal(rsort(['1.0.0+aaa', '1.0.0+bbb', '1.0.0+ccc', '0.9.0'])[0], '1.0.0+ccc');
        const versions = [
            '1.0.0+a.1',
            '1.0.0+10',
            '1.0.0',
            '1.0.0+2',
            '1.0.0+a',
            '1.0.0+b',
            '1.0.0+a.b',
            '1.0.0-rc.1+z',
            '1.0.0+1',
        ];
        const sorted = [
            '1.0.0-rc.1+z',
            '1.0.0',
            '1.0.0+1',
            '1.0.0+2',
            '1.0.0+10',
            '1.0.0+a',
            '1.0.0+a.1',
            '1.0.0+a.b',
            '1.0.0+b',
        ];

        assert.deepEqual(sort(versions), sorted);
        assert.deepEqual(rsort(versions), [...sorted].reverse());
    });
});

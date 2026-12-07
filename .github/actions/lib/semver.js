// SemVer 2.0.0 precedence, for the versions of the npm registry.
// It replaces the `semver` package that npm bundles: an action has no dependencies.
// An invalid version throws, as `semver.gt` does, so a bad registry document stops the job.

const maxLength = 256;

const pattern =
    /^v?(?<major>0|[1-9]\d*)\.(?<minor>0|[1-9]\d*)\.(?<patch>0|[1-9]\d*)(?:-(?<prerelease>(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?(?:\+(?<build>[0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?$/u;

/**
 * @typedef {object} Version
 * @property {number} major
 * @property {number} minor
 * @property {number} patch
 * @property {string[]} prerelease
 * @property {string[]} build The build metadata, which has no precedence.
 */

/**
 * @param {string} version
 * @returns {Version}
 */
export function parse(version) {
    const text = String(version);
    // The limits of `semver`: a longer version or a larger number throws instead of losing precision.
    if (text.length > maxLength) {
        throw new TypeError(`version is longer than ${maxLength} characters`);
    }
    const match = pattern.exec(text.trim());
    if (match === null) {
        throw new TypeError(`Invalid Version: ${version}`);
    }
    const { prerelease, build } = match.groups;
    /** @type {(name: 'major' | 'minor' | 'patch') => number} */
    const number = name => {
        const value = Number(match.groups[name]);
        if (value > Number.MAX_SAFE_INTEGER) {
            throw new TypeError(`Invalid ${name} version`);
        }
        return value;
    };
    return {
        major: number('major'),
        minor: number('minor'),
        patch: number('patch'),
        prerelease: prerelease === undefined ? [] : prerelease.split('.'),
        build: build === undefined ? [] : build.split('.'),
    };
}

/**
 * Numeric identifiers have lower precedence than alphanumeric ones.
 * Two numbers above `Number.MAX_SAFE_INTEGER` can be equal as numbers: then the result is 0, as in `semver`.
 * @param {string} a
 * @param {string} b
 * @returns {number}
 */
function compareIdentifiers(a, b) {
    const numeric = /^[0-9]+$/u;
    const aNumeric = numeric.test(a);
    const bNumeric = numeric.test(b);
    if (aNumeric && bNumeric) {
        return Math.sign(Number(a) - Number(b));
    }
    if (aNumeric !== bNumeric) {
        return aNumeric ? -1 : 1;
    }
    // The caller compares only identifiers that differ as text.
    return a < b ? -1 : 1;
}

/**
 * @param {string} a
 * @param {string} b
 * @returns {-1 | 0 | 1}
 */
export function compare(a, b) {
    const x = parse(a);
    const y = parse(b);
    for (const part of /** @type {const} */ (['major', 'minor', 'patch'])) {
        if (x[part] !== y[part]) {
            return x[part] < y[part] ? -1 : 1;
        }
    }
    // A version without a prerelease has the higher precedence.
    if (x.prerelease.length === 0 || y.prerelease.length === 0) {
        return /** @type {-1 | 0 | 1} */ (Math.sign(y.prerelease.length - x.prerelease.length));
    }
    for (let index = 0; index < Math.max(x.prerelease.length, y.prerelease.length); index++) {
        if (index >= x.prerelease.length) {
            return -1;
        }
        if (index >= y.prerelease.length) {
            return 1;
        }
        if (x.prerelease[index] !== y.prerelease[index]) {
            // As `semver` does, the first identifiers that differ as text decide,
            // also when they are numbers above `Number.MAX_SAFE_INTEGER` that are equal as numbers.
            return /** @type {-1 | 0 | 1} */ (compareIdentifiers(x.prerelease[index], y.prerelease[index]));
        }
    }
    return 0;
}

/** @type {(a: string, b: string) => boolean} */
export const gt = (a, b) => compare(a, b) > 0;

/** @type {(a: string, b: string) => boolean} */
export const lt = (a, b) => compare(a, b) < 0;

/**
 * @param {string} version
 * @returns {boolean}
 */
export function isPrerelease(version) {
    return parse(version).prerelease.length > 0;
}

/**
 * The order of `semver.compareBuild`: the precedence, and then the build metadata.
 * A version without build metadata comes first, and then the first identifiers that differ as text decide.
 * @param {string} a
 * @param {string} b
 * @returns {-1 | 0 | 1}
 */
export function compareBuild(a, b) {
    const order = compare(a, b);
    if (order !== 0) {
        return order;
    }
    const x = parse(a).build;
    const y = parse(b).build;
    for (let index = 0; index < Math.max(x.length, y.length); index++) {
        if (index >= x.length) {
            return -1;
        }
        if (index >= y.length) {
            return 1;
        }
        if (x[index] !== y[index]) {
            return /** @type {-1 | 0 | 1} */ (compareIdentifiers(x[index], y[index]));
        }
    }
    return 0;
}

/**
 * As `semver.sort` does, it orders by `compareBuild`, so versions that differ only by build metadata have one order.
 * @param {string[]} versions
 * @returns {string[]} A new array, lowest first.
 */
export function sort(versions) {
    return [...versions].sort(compareBuild);
}

/**
 * As `semver.rsort` does, it orders by `compareBuild`.
 * @param {string[]} versions
 * @returns {string[]} A new array, highest first.
 */
export function rsort(versions) {
    return [...versions].sort((a, b) => compareBuild(b, a));
}

// JSON text that `jq` read before the actions: `jq` skips one UTF-8 byte order mark at the start, and `JSON.parse` does not.

/**
 * Parses JSON text after one leading UTF-8 byte order mark.
 * @param {string} text
 * @returns {any}
 */
export function parseJson(text) {
    return JSON.parse(text.startsWith('﻿') ? text.slice(1) : text);
}

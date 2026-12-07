import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { parseJson } from './json.js';

describe('parseJson', () => {
    it('parses JSON with and without a byte order mark', () => {
        assert.deepEqual(parseJson('{"version":"1.2.3"}'), { version: '1.2.3' });
        assert.deepEqual(parseJson('﻿{"version":"1.2.3"}'), { version: '1.2.3' });
    });

    it('skips only one byte order mark at the start', () => {
        assert.throws(() => parseJson('﻿﻿{}'), SyntaxError);
        assert.throws(() => parseJson(' ﻿{}'), SyntaxError);
    });
});

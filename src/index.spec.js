import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as babel from './babel/index.js';
import * as gulp from './gulp/index.js';
import * as build from './index.js';
import * as jest from './jest/index.js';
import * as prettier from './prettier/index.js';

describe('@perfective/build', () => {
    it('exports each sub-package as a namespace', () => {
        assert.deepEqual(Object.keys(build).sort(), ['babel', 'gulp', 'jest', 'prettier']);
        assert.equal(build.babel, babel);
        assert.equal(build.gulp, gulp);
        assert.equal(build.jest, jest);
        assert.equal(build.prettier, prettier);
    });
});

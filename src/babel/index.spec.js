import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as babel from './index.js';
import { babelPluginImportExtension } from './plugin/import-extension.js';
import { babelPluginRequireExtension } from './plugin/require-extension.js';

describe('@perfective/build/babel', () => {
    it('exports the Babel plugins', () => {
        assert.deepEqual(Object.keys(babel).sort(), ['babelPluginImportExtension', 'babelPluginRequireExtension']);
        assert.equal(babel.babelPluginImportExtension, babelPluginImportExtension);
        assert.equal(babel.babelPluginRequireExtension, babelPluginRequireExtension);
    });
});

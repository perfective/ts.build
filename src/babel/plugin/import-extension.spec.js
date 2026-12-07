import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, it } from 'node:test';

import { transformSync } from '@babel/core';

import { babelPluginImportExtension } from './import-extension.js';

describe('babelPluginImportExtension', () => {
    let directory;

    before(() => {
        directory = fs.mkdtempSync(path.join(os.tmpdir(), 'perfective-build-'));
        fs.mkdirSync(path.join(directory, 'module'));
    });

    after(() => {
        fs.rmSync(directory, { recursive: true, force: true });
    });

    function transform(code, plugin, filename = 'index.js') {
        return transformSync(code, {
            babelrc: false,
            configFile: false,
            filename: path.join(directory, filename),
            plugins: [plugin],
        }).code;
    }

    it('adds the given extension to a relative file import', () => {
        assert.equal(
            transform("import a from './file';", babelPluginImportExtension('js')),
            'import a from "./file.js";',
        );
        assert.equal(
            transform("import b from '../parent/file';", babelPluginImportExtension('js')),
            'import b from "../parent/file.js";',
        );
    });

    it('adds the index file with the given extension to a relative directory import', () => {
        assert.equal(
            transform("import a from './module';", babelPluginImportExtension('js')),
            'import a from "./module/index.js";',
        );
    });

    it('uses the "mjs" extension by default', () => {
        assert.equal(transform("import a from './file';", babelPluginImportExtension()), 'import a from "./file.mjs";');
        assert.equal(
            transform("import a from './module';", babelPluginImportExtension()),
            'import a from "./module/index.mjs";',
        );
    });

    it('keeps a relative import that has a JavaScript extension', () => {
        const plugin = babelPluginImportExtension('js');

        assert.equal(transform("import a from './file.js';", plugin), "import a from './file.js';");
        assert.equal(transform("import a from './file.cjs';", plugin), "import a from './file.cjs';");
        assert.equal(transform("import a from './file.mjs';", plugin), "import a from './file.mjs';");
    });

    it('keeps a package import', () => {
        const plugin = babelPluginImportExtension('js');

        assert.equal(transform("import a from 'package';", plugin), "import a from 'package';");
        assert.equal(transform("import a from '@scope/package/sub';", plugin), "import a from '@scope/package/sub';");
    });

    it('adds the extension to the source of an export declaration', () => {
        const plugin = babelPluginImportExtension('js');

        assert.equal(transform("export * from './file';", plugin), 'export * from "./file.js";');
        assert.equal(transform("export { a } from './module';", plugin), 'export { a } from "./module/index.js";');
    });

    it('keeps an export declaration without a source', () => {
        const plugin = babelPluginImportExtension('js');

        assert.equal(transform('export default 1;', plugin), 'export default 1;');
        assert.equal(transform('export const a = 1;', plugin), 'export const a = 1;');
        assert.equal(transform('const a = 1;\nexport { a };', plugin), 'const a = 1;\nexport { a };');
    });

    it('changes the imports of an ".mjs" file', () => {
        assert.equal(
            transform("import a from './file';", babelPluginImportExtension('mjs'), 'index.mjs'),
            'import a from "./file.mjs";',
        );
    });

    it('keeps the imports of a file that is not an ES module', () => {
        assert.equal(
            transform("import a from './file';", babelPluginImportExtension('js'), 'index.cjs'),
            "import a from './file';",
        );
    });
});

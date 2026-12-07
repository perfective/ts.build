import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import prettier from 'prettier';

import * as preset from './index.js';

describe('@perfective/build/prettier', () => {
    it('exports only the config', () => {
        assert.deepEqual(Object.keys(preset), ['config']);
    });

    it('sets every option explicitly', () => {
        assert.deepEqual(preset.config, {
            arrowParens: 'avoid',
            bracketSameLine: true,
            bracketSpacing: true,
            checkIgnorePragma: false,
            embeddedLanguageFormatting: 'auto',
            endOfLine: 'lf',
            experimentalOperatorPosition: 'start',
            experimentalTernaries: false,
            htmlWhitespaceSensitivity: 'strict',
            insertPragma: false,
            jsxSingleQuote: false,
            objectWrap: 'preserve',
            printWidth: 120,
            proseWrap: 'preserve',
            quoteProps: 'consistent',
            requirePragma: false,
            semi: true,
            singleAttributePerLine: true,
            singleQuote: true,
            tabWidth: 4,
            trailingComma: 'all',
            useTabs: false,
            vueIndentScriptAndStyle: true,
        });
    });

    it('is a valid Prettier config', async () => {
        const code = 'const f = (x) => x ? {"a-b": 1, b: [1,2]} : "y"\n';

        const formatted = await prettier.format(code, { ...preset.config, parser: 'babel' });

        assert.equal(formatted, "const f = x => (x ? { 'a-b': 1, 'b': [1, 2] } : 'y');\n");
    });

    it('supports every option of the installed Prettier version', async () => {
        const info = await prettier.getSupportInfo();
        const options = new Set(info.options.map(option => option.name));

        for (const name of Object.keys(preset.config)) {
            assert.equal(options.has(name), true, `Prettier does not support the "${name}" option`);
        }
    });
});

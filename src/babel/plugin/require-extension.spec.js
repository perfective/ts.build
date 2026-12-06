import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { transformSync } from '@babel/core';

import { babelPluginRequireExtension } from './require-extension.js';

function transform(code) {
    return transformSync(code, {
        babelrc: false,
        configFile: false,
        filename: 'index.js',
        plugins: [babelPluginRequireExtension],
    }).code;
}

describe('babelPluginRequireExtension', () => {
    it('adds the ".cjs" extension to a relative require', () => {
        assert.equal(transform("var a = require('./file');"), 'var a = require("./file.cjs");');
        assert.equal(transform("const b = require('../file');"), 'const b = require("../file.cjs");');
    });

    it('keeps a relative require that has a JavaScript extension', () => {
        assert.equal(transform("var a = require('./file.js');"), "var a = require('./file.js');");
        assert.equal(transform("var a = require('./file.cjs');"), "var a = require('./file.cjs');");
        assert.equal(transform("var a = require('./file.mjs');"), "var a = require('./file.mjs');");
    });

    it('keeps a package require', () => {
        assert.equal(transform("var a = require('package');"), "var a = require('package');");
    });

    it('keeps a call of another function', () => {
        assert.equal(transform("var a = load('./file');"), "var a = load('./file');");
        assert.equal(transform("var a = module.require('./file');"), "var a = module.require('./file');");
    });

    it('keeps a require with an argument that is not a string literal', () => {
        assert.equal(transform('var a = require(name);'), 'var a = require(name);');
    });

    it('keeps a require without arguments', () => {
        assert.equal(transform('var a = require();'), 'var a = require();');
    });
});

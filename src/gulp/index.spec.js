import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as gulp from './index.js';
import { asciidoctorTask } from './task/asciidoctor.js';
import { cleanTask } from './task/clean.js';
import { copyTask } from './task/copy.js';
import { file } from './task/file.js';
import { packageJson } from './task/package.js';
import { typescript } from './task/typescript.js';

describe('@perfective/build/gulp', () => {
    it('exports the Gulp tasks', () => {
        assert.deepEqual(Object.keys(gulp).sort(), [
            'asciidoctor',
            'clean',
            'copy',
            'file',
            'packageJson',
            'typescript',
        ]);
        assert.equal(gulp.asciidoctor, asciidoctorTask);
        assert.equal(gulp.clean, cleanTask);
        assert.equal(gulp.copy, copyTask);
        assert.equal(gulp.file, file);
        assert.equal(gulp.packageJson, packageJson);
        assert.equal(gulp.typescript, typescript);
    });
});

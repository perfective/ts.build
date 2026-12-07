import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { runBuild } from './fixture.js';

const partialOutputTodo =
    'A build that fails in a later step keeps the output of the earlier steps in dist/ (refer to ROADMAP.adoc)';
const configErrorTodo =
    'The build logs an error in the TypeScript config (TS6053), and exits with code 0 (refer to ROADMAP.adoc)';

// The build of a fixture with an error in the source or in the TypeScript config.
// A failed build must leave no dist/, so a release cannot publish a partial package.
describe('a package build with an error', () => {
    it('fails on a type error in the source, and leaves no output', async () => {
        const result = await runBuild('esm', {
            'src/level.ts': content => `${content}export const invalid: number = 'x';\n`,
        });

        assert.notEqual(result.code, 0);
        assert.match(result.log, /TS2322/u);
        assert.equal(result.dist, null);
    });

    it('fails on a type error in a later compile step, and leaves no output', async t => {
        // "import.meta" is an error only in the CommonJS step (TS1343).
        const result = await runBuild('dual', {
            'src/math/sum.ts': content => `${content}export const where: string = import.meta.url;\n`,
        });

        assert.notEqual(result.code, 0);
        assert.match(result.log, /TS1343/u);
        // Delete this branch when a failed build removes the output of its earlier steps.
        // Today, dist/ keeps the ".js" files of the ESM step, which runs before the CommonJS step.
        if (result.dist?.length > 0 && result.dist.every(file => file.endsWith('.js'))) {
            t.todo(partialOutputTodo);
            return;
        }
        assert.equal(result.dist, null);
    });

    it('fails on an error in the TypeScript config', async t => {
        const result = await runBuild('esm', {
            'tsconfig.json': content =>
                content.replace(
                    '"@perfective/build/tsconfig.strict.json"',
                    '"@perfective/build/tsconfig.missing.json"',
                ),
        });

        // Each compile step reports the missing config, and the build reports no other diagnostic.
        const diagnostics = [...result.log.matchAll(/error (TS\d+: [^\r\n]*)/gu)].map(match => match[1]);
        assert.notEqual(diagnostics.length, 0, result.log);
        assert.deepEqual(
            diagnostics.filter(
                diagnostic => diagnostic !== "TS6053: File '@perfective/build/tsconfig.missing.json' not found.",
            ),
            [],
            result.log,
        );
        // Delete this branch when the build fails on an error in the TypeScript config.
        if (result.code === 0) {
            t.todo(configErrorTodo);
            return;
        }
        assert.equal(result.dist, null);
    });
});

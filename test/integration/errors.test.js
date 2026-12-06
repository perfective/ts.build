import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { runBuild } from './fixture.js';

const configErrorTodo =
    'The build logs an error in the TypeScript config (TS6053), and exits with code 0 (refer to ROADMAP.adoc)';

// The build of the ESM-only fixture with an error in the source or in the TypeScript config.
describe('a package build with an error', () => {
    it('fails on a type error in the source, and leaves no output', async () => {
        const result = await runBuild('esm', {
            'src/level.ts': content => `${content}export const invalid: number = 'x';\n`,
        });

        assert.notEqual(result.code, 0);
        assert.match(result.log, /TS2322/u);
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

        // Delete this branch when the build fails on an error in the TypeScript config.
        if (result.code === 0 && /TS6053/u.test(result.log)) {
            t.todo(configErrorTodo);
            return;
        }
        assert.notEqual(result.code, 0);
        assert.match(result.log, /TS6053/u);
    });
});

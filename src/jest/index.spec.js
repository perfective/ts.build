import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import * as jest from './index.js';

describe('@perfective/build/jest', () => {
    it('exports only the config', () => {
        assert.deepEqual(Object.keys(jest), ['config']);
    });

    it('configures ts-jest with 100% coverage thresholds', () => {
        assert.deepEqual(jest.config, {
            preset: 'ts-jest',
            testEnvironment: 'node',
            rootDir: './src',
            collectCoverage: false,
            coverageReporters: ['text'],
            coverageThreshold: {
                global: {
                    statements: 100,
                    branches: 100,
                    functions: 100,
                    lines: 100,
                },
            },
            errorOnDeprecated: true,
            testPathIgnorePatterns: ['/node_modules/', '/dist/'],
            transform: {
                '^.+\\.tsx?$': [
                    'ts-jest',
                    {
                        tsconfig: './tsconfig.json',
                    },
                ],
            },
            verbose: false,
        });
    });

    it('transforms TypeScript files only', () => {
        const pattern = new RegExp(Object.keys(jest.config.transform)[0], 'u');

        assert.equal(pattern.test('src/index.ts'), true);
        assert.equal(pattern.test('src/component.tsx'), true);
        assert.equal(pattern.test('src/index.js'), false);
        assert.equal(pattern.test('src/index.d.ts.map'), false);
    });
});

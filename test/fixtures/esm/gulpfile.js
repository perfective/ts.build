import gulp from 'gulp';

import * as build from '@perfective/build/gulp';

export const clean = build.clean(['./dist', '*.tsbuildinfo']);

export default gulp.series(
    clean,
    build.typescript.esmBuild(),
    build.typescript.tsDeclarations(),
    build.packageJson.packageJson(
        {
            // CommonJS is not supported.
            main: undefined,
            module: './index.js',
            types: './index.d.ts',
            files: ['**/package.json', '**/*.js', '**/*.d.ts'],
        },
        {},
        {
            './alpha': {
                import: './config/alpha/index.js',
                types: './config/alpha/index.d.ts',
            },
            // A sub-path that imports an optional peer dependency.
            './beta': {
                types: './config/beta/index.d.ts',
                import: './config/beta/index.js',
            },
        },
    ),
    build.file.createJsonFile('./dist/alpha/package.json', {
        name: '@fixture/esm/alpha',
        type: 'module',
        module: '../config/alpha/index.js',
        types: '../config/alpha/index.d.ts',
        exports: {
            '.': {
                types: '../config/alpha/index.d.ts',
                import: '../config/alpha/index.js',
            },
        },
        sideEffects: false,
    }),
);

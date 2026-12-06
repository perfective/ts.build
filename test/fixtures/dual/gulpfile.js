import gulp from 'gulp';

import * as build from '@perfective/build/gulp';

export const clean = build.clean(['./dist']);
export const docs = build.asciidoctor();

export default gulp.series(
    clean,
    build.typescript.esmBuild(),
    build.typescript.cjsBuild(),
    build.typescript.tsDeclarations(),
    build.packageJson.subPackageJson('@fixture/dual', {
        type: 'module',
    }),
    build.packageJson.packageJson(),
    build.copy(['./LICENSE*', './README*'], './dist'),
    docs,
);

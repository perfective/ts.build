// A directory import: the ESM build rewrites it to "../math.js", and the CommonJS build to "../math.cjs".
// Neither file exists (refer to ROADMAP.adoc).
export { sum } from '../math';

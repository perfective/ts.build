import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { publishRelease } from './publish-release.js';

process.exitCode = await run(io => publishRelease(io, { client: token => createGitHub({ token }) }));

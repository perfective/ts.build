import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { publishPrCheck } from './publish-pr-check.js';

process.exitCode = await run(io => publishPrCheck(io, { client: token => createGitHub({ token }) }));

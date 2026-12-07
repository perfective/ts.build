import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { publishPrState } from './publish-pr-state.js';

process.exitCode = await run(io => publishPrState(io, { client: token => createGitHub({ token }) }));

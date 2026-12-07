import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { claudePrReady } from './claude-pr-ready.js';

process.exitCode = await run(io => claudePrReady(io, { client: token => createGitHub({ token }) }));

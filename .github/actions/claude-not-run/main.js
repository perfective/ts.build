import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { claudeNotRun } from './claude-not-run.js';

process.exitCode = await run(io => claudeNotRun(io, { client: token => createGitHub({ token }) }));

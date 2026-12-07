import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { claudeLock } from './claude-lock.js';

process.exitCode = await run(io => claudeLock(io, { client: token => createGitHub({ token }) }));

import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { cursorFixResolve } from './cursor-fix-resolve.js';

process.exitCode = await run(io => cursorFixResolve(io, { client: token => createGitHub({ token }) }));

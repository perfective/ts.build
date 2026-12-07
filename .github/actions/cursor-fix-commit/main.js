import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { cursorFixCommit } from './cursor-fix-commit.js';

process.exitCode = await run(io => cursorFixCommit(io, { client: token => createGitHub({ token }) }));

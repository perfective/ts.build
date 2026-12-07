import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { cursorFixRound } from './cursor-fix-round.js';

process.exitCode = await run(io => cursorFixRound(io, { client: token => createGitHub({ token }) }));

import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { cursorFixFindings } from './cursor-fix-findings.js';

process.exitCode = await run(io => cursorFixFindings(io, { client: token => createGitHub({ token }) }));

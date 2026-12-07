import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { cursorFixReport } from './cursor-fix-report.js';

process.exitCode = await run(io => cursorFixReport(io, { client: token => createGitHub({ token }) }));

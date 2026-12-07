import { run } from '../lib/core.js';
import { exec } from '../lib/exec.js';
import { npmRun } from './npm-run.js';

process.exitCode = await run(io => npmRun(io, { exec, cwd: process.env.GITHUB_WORKSPACE ?? process.cwd() }));

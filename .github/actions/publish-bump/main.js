import { run } from '../lib/core.js';
import { exec } from '../lib/exec.js';
import { publishBump } from './publish-bump.js';

process.exitCode = await run(io => publishBump(io, { exec, cwd: process.env.GITHUB_WORKSPACE ?? process.cwd() }));

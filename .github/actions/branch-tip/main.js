import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { branchTip } from './branch-tip.js';

process.exitCode = await run(io => branchTip(io, { client: token => createGitHub({ token }) }));

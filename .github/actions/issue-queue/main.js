import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { issueQueue } from './issue-queue.js';

process.exitCode = await run(io => issueQueue(io, { client: token => createGitHub({ token }) }));

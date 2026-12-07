import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { claudeIssuePr } from './claude-issue-pr.js';

process.exitCode = await run(io => claudeIssuePr(io, { client: token => createGitHub({ token }) }));

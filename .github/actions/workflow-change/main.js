import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { workflowChange } from './workflow-change.js';

process.exitCode = await run(io => workflowChange(io, { client: token => createGitHub({ token }) }));

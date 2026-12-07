import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { cursorFixReplies } from './cursor-fix-replies.js';

process.exitCode = await run(io => cursorFixReplies(io, { client: token => createGitHub({ token }) }));

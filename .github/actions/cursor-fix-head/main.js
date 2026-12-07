import { run } from '../lib/core.js';
import { exec } from '../lib/exec.js';
import { createGitHub } from '../lib/github.js';
import { cursorFixHead } from './cursor-fix-head.js';

process.exitCode = await run(io =>
    cursorFixHead(io, {
        client: token => createGitHub({ token }),
        exec,
        cwd: process.env.GITHUB_WORKSPACE ?? process.cwd(),
    }),
);

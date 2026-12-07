import { setTimeout } from 'node:timers/promises';

import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { cursorFixRoute } from './cursor-fix-route.js';

process.exitCode = await run(io =>
    cursorFixRoute(io, { client: token => createGitHub({ token }), sleep: setTimeout, now: Date.now }),
);

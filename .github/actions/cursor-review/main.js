import { setTimeout } from 'node:timers/promises';

import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { cursorReview } from './cursor-review.js';

process.exitCode = await run(io =>
    cursorReview(io, { client: token => createGitHub({ token }), sleep: setTimeout, now: Date.now }),
);

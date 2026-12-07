import { setTimeout } from 'node:timers/promises';

import { run } from '../lib/core.js';
import { createGitHub } from '../lib/github.js';
import { supersedeReviews } from './supersede-reviews.js';

process.exitCode = await run(io =>
    supersedeReviews(io, { client: token => createGitHub({ token }), sleep: setTimeout }),
);

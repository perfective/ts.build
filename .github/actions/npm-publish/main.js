import { tmpdir } from 'node:os';
import { setTimeout } from 'node:timers/promises';

import { run } from '../lib/core.js';
import { exec } from '../lib/exec.js';
import { createGitHub } from '../lib/github.js';
import { npmPublish } from './npm-publish.js';

process.exitCode = await run(io =>
    npmPublish(io, {
        client: token => createGitHub({ token }),
        exec,
        fetch,
        now: Date.now,
        sleep: setTimeout,
        temp: io.env.RUNNER_TEMP ?? tmpdir(),
    }),
);

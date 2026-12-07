import { tmpdir } from 'node:os';

import { run } from '../lib/core.js';
import { exec } from '../lib/exec.js';
import { createGitHub } from '../lib/github.js';
import { publishTag } from './publish-tag.js';

process.exitCode = await run(io =>
    publishTag(io, { client: token => createGitHub({ token }), exec, temp: io.env.RUNNER_TEMP ?? tmpdir() }),
);

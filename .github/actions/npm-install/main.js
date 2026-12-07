import { run } from '../lib/core.js';
import { exec } from '../lib/exec.js';
import { npmInstall } from './npm-install.js';

process.exitCode = await run(io => npmInstall(io, { exec }));

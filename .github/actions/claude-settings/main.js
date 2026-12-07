import { run } from '../lib/core.js';
import { exec } from '../lib/exec.js';
import { claudeSettings } from './claude-settings.js';

process.exitCode = await run(io => claudeSettings(io, { exec, cwd: process.env.GITHUB_WORKSPACE ?? process.cwd() }));

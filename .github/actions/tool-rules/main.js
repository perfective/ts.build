import { run } from '../lib/core.js';
import { toolRulesAction } from './tool-rules.js';

process.exitCode = await run(toolRulesAction);

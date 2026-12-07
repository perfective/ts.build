import { run } from '../lib/core.js';
import { cursorFixTask } from './cursor-fix-task.js';

process.exitCode = await run(cursorFixTask);

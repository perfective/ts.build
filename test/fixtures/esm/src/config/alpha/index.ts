import { sep } from 'node:path';

import cjs from '@fixture/cjs';
import { exclamation } from '@fixture/vendor';

// The source already has the ".js" extension, which "moduleResolution: bundler" accepts.
import { defaultLevel } from '../../level.js';

/**
 * A configuration of the "alpha" plugin.
 */
export interface AlphaConfig {
    readonly level: 'error' | 'warn';
}

export function alpha(level: AlphaConfig['level'] = defaultLevel): AlphaConfig {
    return { level };
}

export function alphaName(): string {
    return `alpha${exclamation}`;
}

// A value of a Node.js built-in module.
export const separator: string = sep;

// A value of the module.exports of a CommonJS package, through a default import.
export const mark: string = cjs.mark;

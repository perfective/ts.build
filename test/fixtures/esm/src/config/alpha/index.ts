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

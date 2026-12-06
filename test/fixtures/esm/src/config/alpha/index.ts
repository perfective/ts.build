/**
 * A configuration of the "alpha" plugin.
 */
export interface AlphaConfig {
    readonly level: 'error' | 'warn';
}

export function alpha(level: AlphaConfig['level'] = 'error'): AlphaConfig {
    return { level };
}

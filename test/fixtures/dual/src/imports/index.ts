// A side-effect import.
import './register';
// A relative import that already has the extension.
import { sum } from './sum.js';

export function add(a: number, b: number): number {
    return sum(a, b);
}

// A dynamic import.
export async function lazySum(a: number, b: number): Promise<number> {
    const loaded = await import('./sum');
    return loaded.sum(a, b);
}

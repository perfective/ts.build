import { sum } from '../../math/sum';

export function label(name: string, count: number): string {
    return `${name}: ${sum(count, 1)}`;
}

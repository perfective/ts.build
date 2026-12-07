import { sum } from '../sum';

export function twice(value: number): number {
    return sum(value, value);
}

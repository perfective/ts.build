export * from './case';
export { label } from './format/label';
export { default as greet } from './greet';

export function shout(value: string): string {
    return value.toUpperCase();
}

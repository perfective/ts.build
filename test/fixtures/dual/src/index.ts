import greet from './text/greet';

export { sum } from './math/sum';
export * as text from './text/index';

export const answer: number = 42;
export const greeting: string = greet('World');

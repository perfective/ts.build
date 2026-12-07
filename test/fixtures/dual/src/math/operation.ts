// A module with only types: the build removes its re-export without the "type" modifier from the JavaScript.
export type Operation = (a: number, b: number) => number;

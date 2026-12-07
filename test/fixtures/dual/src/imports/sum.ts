let calls = 0;

export function sum(a: number, b: number): number {
    calls += 1;
    return a + b;
}

// The calls of "sum" in this instance of the module: the ES module and the CommonJS module count apart.
export function sumCalls(): number {
    return calls;
}

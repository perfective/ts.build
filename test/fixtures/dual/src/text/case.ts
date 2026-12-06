/**
 * A class: an `instanceof` check works across the entry points only when they share one module instance.
 */
export class Word {
    public constructor(public readonly value: string) {}
}

export function word(value: string): Word {
    return new Word(value);
}

export function lower(value: string): string {
    return value.toLowerCase();
}

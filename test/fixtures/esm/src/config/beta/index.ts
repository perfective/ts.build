// An optional peer dependency: only this entry point imports it, so the root works without it.
import { plugin } from '@fixture/peer';

export function beta(): string {
    return `${plugin}!`;
}

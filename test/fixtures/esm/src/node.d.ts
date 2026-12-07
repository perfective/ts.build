// The fixture has no "@types/node", so it declares only the Node.js built-in module that it imports.
declare module 'node:path' {
    export const sep: string;
}

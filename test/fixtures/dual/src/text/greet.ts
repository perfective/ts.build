import { exclamation } from '@fixture/vendor';

export default function greet(name: string): string {
    return `Hello, ${name}${exclamation}`;
}

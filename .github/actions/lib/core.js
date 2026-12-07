// The runner side of a JavaScript action: inputs, outputs, log commands, and the step summary.
// It has no dependencies, so the actions run from the repository files without a build step.
import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

/**
 * Escapes a message of a workflow command.
 * @param {string} value
 * @returns {string}
 */
export function escapeData(value) {
    return String(value).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
}

/**
 * The environment variable of an input: `INPUT_` and the name in upper case, with spaces as `_`.
 * @param {string} name
 * @returns {string}
 */
export function inputVariable(name) {
    return `INPUT_${name.replaceAll(' ', '_').toUpperCase()}`;
}

/**
 * Creates the I/O of one action run.
 * @param {object} [options]
 * @param {NodeJS.ProcessEnv} [options.env]
 * @param {(line: string) => void} [options.write] Writes one line to the log.
 * @param {(file: string, text: string) => void} [options.append] Appends text to a file.
 */
export function createIo({
    env = process.env,
    write = line => process.stdout.write(`${line}\n`),
    append = (file, text) => appendFileSync(file, text, 'utf8'),
} = {}) {
    /**
     * An input without the whitespace around it.
     * @type {(name: string) => string}
     */
    function input(name) {
        return raw(name).trim();
    }

    /**
     * An input as the workflow passed it, for a check that must see the whitespace too.
     * @type {(name: string) => string}
     */
    function raw(name) {
        return env[inputVariable(name)] ?? '';
    }

    /** @type {(name: string) => string} */
    function required(name) {
        const value = input(name);
        if (value === '') {
            throw new Error(`The input "${name}" is required.`);
        }
        return value;
    }

    /** @type {(variable: string, text: string) => void} */
    function appendTo(variable, text) {
        const file = env[variable];
        if (file === undefined || file === '') {
            throw new Error(`The runner did not set ${variable}.`);
        }
        append(file, text);
    }

    return {
        env,
        input,
        raw,
        required,
        /** @type {(message: string) => void} */
        info: message => write(String(message)),
        /** @type {(message: string) => void} */
        notice: message => write(`::notice::${escapeData(message)}`),
        /** @type {(message: string) => void} */
        warning: message => write(`::warning::${escapeData(message)}`),
        /** @type {(message: string) => void} */
        error: message => write(`::error::${escapeData(message)}`),
        /** @type {(value: string) => void} */
        mask: value => write(`::add-mask::${escapeData(value)}`),
        /**
         * Sets a step output. A random delimiter keeps a value with new lines in one output.
         * @type {(name: string, value: string) => void}
         */
        output(name, value) {
            const delimiter = `ghadelimiter_${randomUUID()}`;
            appendTo('GITHUB_OUTPUT', `${name}<<${delimiter}\n${value}\n${delimiter}\n`);
        },
        /**
         * Appends the text and a new line to the step summary, as `echo` does.
         * @type {(markdown: string) => void}
         */
        summary(markdown) {
            appendTo('GITHUB_STEP_SUMMARY', `${markdown}\n`);
        },
    };
}

/** An error that ends the step with its own exit code, for example the exit code of a child process. */
export class ExitCodeError extends Error {
    /**
     * @param {string} message
     * @param {number} exitCode A code from 1 to 255. Any other value gives 1.
     */
    constructor(message, exitCode) {
        super(message);
        this.name = 'ExitCodeError';
        this.exitCode = Number.isInteger(exitCode) && exitCode >= 1 && exitCode <= 255 ? exitCode : 1;
    }
}

/**
 * Runs an action: an error fails the step with an `::error::` line.
 * The exit code is 1, or the code of an `ExitCodeError`.
 * @param {(io: ReturnType<typeof createIo>) => Promise<unknown>} action
 * @param {ReturnType<typeof createIo>} [io]
 * @returns {Promise<number>} The exit code.
 */
export async function run(action, io = createIo()) {
    try {
        await action(io);
        return 0;
    } catch (error) {
        io.error(error instanceof Error ? error.message : String(error));
        return error instanceof ExitCodeError ? error.exitCode : 1;
    }
}

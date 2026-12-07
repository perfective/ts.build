// Runs a command without a shell: the arguments are never parsed again.
import { spawn } from 'node:child_process';
import { constants } from 'node:os';

/**
 * @typedef {object} ExecResult
 * @property {number} code The exit code. A signal gives 128 plus its number, as a shell gives, for example 143 for SIGTERM.
 * @property {string} stdout
 * @property {string} stderr
 */

/**
 * @typedef {(command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>} Exec
 */

/**
 * @typedef {object} LogStream
 * @property {(chunk: Buffer) => unknown} write `false` asks the command to wait for `drain`, as a writable stream does.
 * @property {(event: 'drain', listener: () => void) => unknown} once
 */

/**
 * @typedef {object} ExecOptions
 * @property {string | Buffer} [input] The standard input.
 * @property {NodeJS.ProcessEnv} [env] The environment. The default is the environment of the action.
 * @property {string} [cwd]
 * @property {boolean} [stream] Also write the output to the log, as `tee` does.
 * @property {boolean} [keep] Keep the output in the result. The default is true.
 * A streamed command with `keep: false` writes its output only to the log, and the result has empty texts,
 * so a long output takes no memory.
 * @property {{ stdout: LogStream, stderr: LogStream }} [log]
 * The log of a streamed output. The default is the output of the action.
 */

/** @type {Exec} */
export function exec(
    command,
    args,
    { input, env = process.env, cwd, stream = false, keep = true, log = process } = {},
) {
    return new Promise((resolve, reject) => {
        // Without an input, the standard input is `/dev/null`, as an empty pipe ends at once too.
        // It must not be a socket: Node.js makes its pipes from Unix sockets, and `bash -c` with a socket as its input
        // takes the rshd path, reads `~/.bashrc`, and does not read `BASH_ENV`.
        const child = spawn(command, args, {
            env,
            cwd,
            stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
        });
        /**
         * Collects or streams one output. When the log asks to wait, the output pauses until the log drains,
         * so the command waits, as it waits on a full pipe, and the log never queues a long output.
         * @param {import('node:stream').Readable} source
         * @param {LogStream} destination
         * @returns {Buffer[]}
         */
        const forward = (source, destination) => {
            /** @type {Buffer[]} */
            const chunks = [];
            source.on('data', chunk => {
                if (keep) {
                    chunks.push(chunk);
                }
                if (stream && destination.write(chunk) === false) {
                    source.pause();
                    destination.once('drain', () => source.resume());
                }
            });
            return chunks;
        };
        const stdout = forward(child.stdout, log.stdout);
        const stderr = forward(child.stderr, log.stderr);
        child.on('error', reject);
        child.on('close', (code, signal) => {
            resolve({
                // `close` gives either the code or the signal.
                code: code ?? 128 + constants.signals[/** @type {NodeJS.Signals} */ (signal)],
                stdout: Buffer.concat(stdout).toString('utf8'),
                stderr: Buffer.concat(stderr).toString('utf8'),
            });
        });
        child.stdin?.end(input);
    });
}

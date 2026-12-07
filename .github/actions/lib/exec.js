// Runs a command without a shell: the arguments are never parsed again.
import { spawn } from 'node:child_process';

/**
 * @typedef {object} ExecResult
 * @property {number} code The exit code. A signal gives 1.
 * @property {string} stdout
 * @property {string} stderr
 */

/**
 * @typedef {(command: string, args: string[], options?: ExecOptions) => Promise<ExecResult>} Exec
 */

/**
 * @typedef {object} ExecOptions
 * @property {string | Buffer} [input] The standard input.
 * @property {NodeJS.ProcessEnv} [env] The environment. The default is the environment of the action.
 * @property {string} [cwd]
 * @property {boolean} [stream] Also write the output to the log, as `tee` does.
 * @property {{ stdout: { write: (chunk: Buffer) => unknown }, stderr: { write: (chunk: Buffer) => unknown } }} [log]
 * The log of a streamed output. The default is the output of the action.
 */

/** @type {Exec} */
export function exec(command, args, { input, env = process.env, cwd, stream = false, log = process } = {}) {
    return new Promise((resolve, reject) => {
        const child = spawn(command, args, { env, cwd, stdio: ['pipe', 'pipe', 'pipe'] });
        /** @type {Buffer[]} */
        const stdout = [];
        /** @type {Buffer[]} */
        const stderr = [];
        child.stdout.on('data', chunk => {
            stdout.push(chunk);
            if (stream) {
                log.stdout.write(chunk);
            }
        });
        child.stderr.on('data', chunk => {
            stderr.push(chunk);
            if (stream) {
                log.stderr.write(chunk);
            }
        });
        child.on('error', reject);
        child.on('close', code => {
            resolve({
                code: code ?? 1,
                stdout: Buffer.concat(stdout).toString('utf8'),
                stderr: Buffer.concat(stderr).toString('utf8'),
            });
        });
        child.stdin.end(input);
    });
}

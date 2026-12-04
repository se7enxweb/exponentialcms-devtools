/**
 * Node's side of the command line: stdout, stderr, stdin, files and their permission bits. Kept apart from bin.ts so
 * it can be tested without starting a process.
 */
import { readFile, stat } from 'node:fs/promises';
import type { CliIo } from './cli.js';

/** Reads all of a stream as bytes. */
export async function readAll(stream: AsyncIterable<unknown>): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  for await (const chunk of stream) {
    chunks.push(typeof chunk === 'string' ? new TextEncoder().encode(chunk) : (chunk as Uint8Array));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

/**
 * The io of main() for a Node process.
 *
 *   const controller = new AbortController();
 *   process.exitCode = await main(process.argv.slice(2), process.env, nodeIo(controller.signal));
 */
export function nodeIo(signal?: AbortSignal, proc: NodeJS.Process = process): CliIo {
  return {
    stdout: (text) => {
      proc.stdout.write(text);
    },
    stderr: (text) => {
      proc.stderr.write(text);
    },
    stdinIsTTY: proc.stdin.isTTY === true,
    readStdin: () => readAll(proc.stdin),
    readFile: (path) => readFile(path, 'utf8'),
    // permission bits mean nothing on Windows: no warning there
    fileMode: async (path) => (proc.platform === 'win32' ? undefined : (await stat(path)).mode),
    ...(signal ? { signal } : {}),
  };
}

#!/usr/bin/env node
/**
 * exponential-devtools: the command line (see cli.ts and `exponential-devtools --help`). This file only connects
 * main() to Node's process, files and stdin.
 */
import { readFile } from 'node:fs/promises';
import { main } from './cli.js';

async function readStdin(): Promise<Uint8Array> {
  if (process.stdin.isTTY) {
    return new Uint8Array();
  }
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : (chunk as Buffer));
  }
  return new Uint8Array(Buffer.concat(chunks));
}

const controller = new AbortController();
process.once('SIGINT', () => controller.abort());

main(process.argv.slice(2), process.env, {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  readStdin,
  readFile: (path) => readFile(path, 'utf8'),
  signal: controller.signal,
}).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`exponential-devtools: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);

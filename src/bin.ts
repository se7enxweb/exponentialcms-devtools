#!/usr/bin/env node
/**
 * exponential-devtools: the command line (see cli.ts and `exponential-devtools --help`). This file only connects
 * main() to Node's process (node-io.ts); Ctrl+C aborts what is running and exits with 130.
 */
import { main } from './cli.js';
import { nodeIo } from './node-io.js';

const controller = new AbortController();
process.once('SIGINT', () => controller.abort());

main(process.argv.slice(2), process.env, nodeIo(controller.signal)).then(
  (code) => {
    process.exitCode = code;
  },
  (error: unknown) => {
    process.stderr.write(`exponential-devtools: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exitCode = 1;
  },
);

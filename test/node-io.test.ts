import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { chmod, mkdtemp, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { Readable } from 'node:stream';
import { signWebhook } from '@exponentialcms/client';
import { nodeIo, readAll } from '../src/node-io.js';

// a folder inside build-test, which the next test run removes
const scratch = (): Promise<string> => mkdtemp(join(resolve('build-test'), 'tmp-'));
const bin = resolve('build-test/src/bin.js');

function runBin(args: string[], stdin: string): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((done, fail) => {
    const child = spawn(process.execPath, [bin, ...args], { stdio: ['pipe', 'pipe', 'pipe'], env: { PATH: process.env['PATH'] ?? '' } });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', fail);
    child.on('close', (code) => done({ code, stdout, stderr }));
    child.stdin.end(stdin);
  });
}

test('readAll joins string and byte chunks exactly', async () => {
  const bytes = await readAll(Readable.from([Buffer.from('ab'), 'c\r\n', Buffer.from([0xe2, 0x82, 0xac])]));
  assert.deepEqual([...bytes], [0x61, 0x62, 0x63, 0x0d, 0x0a, 0xe2, 0x82, 0xac]);
});

test('nodeIo reads files and their permission bits; none on Windows', { skip: process.platform === 'win32' ? 'POSIX permissions' : false }, async () => {
  const dir = await scratch();
  const file = join(dir, 'key');
  await writeFile(file, 'expk_1_s\n');
  await chmod(file, 0o640);
  const io = nodeIo();
  assert.equal(await io.readFile(file), 'expk_1_s\n');
  assert.equal(((await io.fileMode?.(file)) ?? 0) & 0o777, 0o640);
  const windows = nodeIo(undefined, { platform: 'win32', stdin: { isTTY: false }, stdout: process.stdout, stderr: process.stderr } as unknown as NodeJS.Process);
  assert.equal(await windows.fileMode?.(file), undefined);
  assert.equal(typeof io.stdinIsTTY, 'boolean');
  const controller = new AbortController();
  assert.equal(nodeIo(controller.signal).signal, controller.signal);
});

test('the bin: --help, piped webhook body, refused key argument, open secret file warning', { skip: process.platform === 'win32' ? 'POSIX permissions' : false }, async () => {
  const help = await runBin(['--help'], '');
  assert.equal(help.code, 0);
  assert.match(help.stdout, /^Usage: exponential-devtools/);

  const dir = await scratch();
  const secretFile = join(dir, 'secret');
  await writeFile(secretFile, 's3cret');
  await chmod(secretFile, 0o600);
  const body = '{"data":{"contentEvent":{"id":"1"}}}\n';
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = await signWebhook('s3cret', timestamp, body);
  const valid = await runBin(['verify-webhook', '--secret-file', secretFile, '--timestamp', timestamp, '--signature', signature, '--json'], body);
  assert.equal(valid.code, 0, valid.stderr);
  assert.deepEqual(JSON.parse(valid.stdout), { ok: true, bytes: Buffer.byteLength(body) });
  assert.equal(valid.stderr, '');

  await chmod(secretFile, 0o644);
  const open = await runBin(['verify-webhook', '--secret-file', secretFile, '--timestamp', timestamp, '--signature', signature], body);
  assert.equal(open.code, 0);
  assert.match(open.stderr, /can be read by other users \(mode 644\)/);

  const changed = await runBin(['verify-webhook', '--secret-file', secretFile, '--timestamp', timestamp, '--signature', signature], body.trimEnd());
  assert.equal(changed.code, 1);

  const refused = await runBin(['ping', 'https://www.example.com', '--key', 'expk_1_x'], '');
  assert.equal(refused.code, 2);
  assert.equal(refused.stderr.includes('expk_1_x'), false);
});

/**
 * The command line and the middleware against a real Exponential: EXPONENTIAL_CONTRACT_URL (a demo or test site,
 * never production). Anonymous reads only; nothing is written.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createClient } from '@exponentialcms/client';
import { main, type CliIo } from '../src/cli.js';
import { devtoolsMiddleware, summarize } from '../src/index.js';

const url = process.env['EXPONENTIAL_CONTRACT_URL'];
const skip = url ? false : 'EXPONENTIAL_CONTRACT_URL is not set';

async function cli(argv: string[]): Promise<{ code: number; stdout: string; stderr: string }> {
  let stdout = '';
  let stderr = '';
  const io: CliIo = {
    stdout: (t) => {
      stdout += t;
    },
    stderr: (t) => {
      stderr += t;
    },
    readStdin: async () => new Uint8Array(),
    readFile: async () => {
      throw new Error('no files in the contract test');
    },
  };
  // anonymous: no key from the environment
  const code = await main(argv, {}, io);
  return { code, stdout, stderr };
}

test('ping answers with a siteaccess, its languages and the schema hash', { skip }, async () => {
  const result = await cli(['ping', url ?? '', '--json']);
  assert.equal(result.code, 0, result.stderr);
  const ping = JSON.parse(result.stdout) as { siteaccess: string | null; languages: string[]; schemaHash: string | null; status: number };
  assert.equal(ping.status, 200);
  assert.equal(typeof ping.siteaccess, 'string');
  assert.ok(ping.languages.length > 0);
  assert.match(ping.schemaHash ?? '', /^[0-9a-f]+$/);
});

test('query returns data with cache tags', { skip }, async () => {
  const result = await cli(['query', url ?? '', '--query', 'query ($a: String) { node(urlAlias: $a) { id name } }', '--variables', '{"a": ""}', '--json']);
  assert.equal(result.code, 0, result.stderr + result.stdout);
  const answer = JSON.parse(result.stdout) as { data: { node: { id: number; name: string } | null }; cacheTags: string[]; requestId: string | null };
  assert.ok(answer.data.node);
  assert.ok(answer.cacheTags.includes('ez-all'));
  assert.ok(answer.cacheTags.includes(`c${answer.data.node.id}`) || answer.cacheTags.some((t) => /^c\d+$/.test(t)));
  assert.ok(answer.requestId);
});

test('tags lists the cache tags of the root page', { skip }, async () => {
  const result = await cli(['tags', url ?? '', '', '--json']);
  assert.equal(result.code, 0, result.stderr);
  const answer = JSON.parse(result.stdout) as { cacheTags: string[] };
  assert.ok(answer.cacheTags.includes('ez-all'));
});

test('the middleware records what the site sends', { skip }, async () => {
  const devtools = devtoolsMiddleware();
  const client = createClient({ url: url ?? '', middleware: [devtools] });
  await client.execute('query ContractRoot { node(urlAlias: "") { id name } }');
  const [entry] = devtools.store.snapshot().entries;
  assert.equal(entry?.state, 'done');
  assert.equal(entry?.operationName, 'ContractRoot');
  assert.match(entry?.documentHash ?? '', /^[0-9a-f]{16}$/);
  assert.ok(entry?.schemaHash);
  assert.ok(entry?.requestId);
  assert.ok(entry?.cacheTags.includes('ez-all'));
  assert.equal(summarize(devtools.store).count, 1);
});

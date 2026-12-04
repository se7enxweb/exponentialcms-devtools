import { test } from 'node:test';
import assert from 'node:assert/strict';
import { signWebhook, type FetchLike } from '@exponentialcms/client';
import { EVENTS_DOCUMENT, PING_DOCUMENT, TAGS_DOCUMENT, USAGE, checkUrl, main, type CliIo } from '../src/cli.js';
import { fakeFetch, headersOf, type FakeAnswer } from './helpers.js';

interface Run {
  code: number;
  stdout: string;
  stderr: string;
  calls: ReturnType<typeof fakeFetch>['calls'];
}

async function run(argv: string[], options: { answers?: FakeAnswer[]; env?: Record<string, string>; files?: Record<string, string>; stdin?: string; now?: number; signal?: AbortSignal; tty?: boolean; modes?: Record<string, number>; fetch?: FetchLike } = {}): Promise<Run> {
  const { fetch, calls } = fakeFetch(options.answers ?? []);
  let stdout = '';
  let stderr = '';
  let clock = options.now ?? 1_700_000_000_000;
  const io: CliIo = {
    stdout: (t) => {
      stdout += t;
    },
    stderr: (t) => {
      stderr += t;
    },
    readStdin: async () => new TextEncoder().encode(options.stdin ?? ''),
    readFile: async (path) => {
      const content = options.files?.[path];
      if (content === undefined) {
        throw new Error(`ENOENT: ${path}`);
      }
      return content;
    },
    fetch: options.fetch ?? fetch,
    now: () => (clock += 7),
    ...(options.signal ? { signal: options.signal } : {}),
    ...(options.tty !== undefined ? { stdinIsTTY: options.tty } : {}),
    ...(options.modes ? { fileMode: async (path: string) => options.modes?.[path] } : {}),
  };
  const code = await main(argv, options.env ?? {}, io);
  return { code, stdout, stderr, calls };
}

const siteHeaders = {
  'X-GraphQL-Schema': '19deb36636de',
  'X-Request-Id': 'abc123',
  'X-RateLimit-Limit': '120',
  'X-RateLimit-Remaining': '119',
  'X-RateLimit-Reset': '60',
};

function bodyOf(call: { init: RequestInit } | undefined): { query?: string; variables?: Record<string, unknown>; operationName?: string } {
  return JSON.parse(String(call?.init.body ?? '{}')) as { query?: string; variables?: Record<string, unknown> };
}

test('--help prints the usage; no command is a usage error', async () => {
  const help = await run(['--help']);
  assert.equal(help.code, 0);
  assert.equal(help.stdout, `${USAGE}\n`);
  const none = await run([]);
  assert.equal(none.code, 2);
  const unknown = await run(['frobnicate', 'https://www.example.com']);
  assert.equal(unknown.code, 2);
  assert.match(unknown.stderr, /unknown command: frobnicate/);
  const badFlag = await run(['ping', 'https://www.example.com', '--nope']);
  assert.equal(badFlag.code, 2);
});

test('a key, token or secret as an argument is refused before anything is sent', async () => {
  for (const flag of ['--key', '--key=expk_1_x', '--api-key', '--token', '--secret', '--password', '-key']) {
    const result = await run(['ping', 'https://www.example.com', flag, 'expk_1_x']);
    assert.equal(result.code, 2, flag);
    assert.match(result.stderr, /not accepted|holds an API key/, flag);
    assert.equal(result.stderr.includes('expk_1_x'), false, 'the secret is not echoed');
    assert.equal(result.calls.length, 0);
  }
});

test('checkUrl: https, or http on localhost only; no credentials in the address', () => {
  assert.equal(checkUrl('https://www.example.com/'), 'https://www.example.com');
  assert.equal(checkUrl('http://localhost:8080'), 'http://localhost:8080');
  assert.equal(checkUrl('http://127.0.0.1/api/graphql'), 'http://127.0.0.1/api/graphql');
  assert.equal(checkUrl('http://[::1]:3000'), 'http://[::1]:3000');
  assert.throws(() => checkUrl('http://site.localhost'), /not https/, 'only localhost itself');
  assert.equal(checkUrl('http://127.1'), 'http://127.0.0.1', 'the parser normalizes 127.1');
  assert.throws(() => checkUrl('http://128.0.0.1'), /not https/);
  assert.throws(() => checkUrl('http://[::2]'), /not https/);
  assert.throws(() => checkUrl('http://localhost@evil.example.com'), /not https|user name/);
  assert.throws(() => checkUrl('http://www.example.com'), /not https/);
  assert.throws(() => checkUrl('http://localhost.example.com'), /not https/);
  assert.throws(() => checkUrl('ftp://localhost'), /not https/);
  assert.throws(() => checkUrl('https://user:pw@www.example.com'), /user name or password/);
  assert.throws(() => checkUrl('www.example.com'), /not an address/);
  assert.throws(() => checkUrl(undefined), /missing/);
});

test('ping: siteaccess, languages, schema hash, timing', async () => {
  const result = await run(['ping', 'https://www.example.com', '--siteaccess', 'eng'], {
    answers: [{ body: { data: { siteaccess: { name: 'eng', languages: ['eng-GB', 'ger-DE'], schemaHash: '19deb36636de' } } }, headers: siteHeaders }],
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.calls[0]?.url, 'https://www.example.com/api/graphql');
  assert.equal(headersOf(result.calls[0])['X-Siteaccess'], 'eng');
  assert.equal(headersOf(result.calls[0])['Authorization'], undefined, 'anonymous without a key');
  assert.equal(bodyOf(result.calls[0]).query, PING_DOCUMENT);
  assert.match(result.stdout, /siteaccess {2}eng/);
  assert.match(result.stdout, /languages {3}eng-GB, ger-DE/);
  assert.match(result.stdout, /schema {6}19deb36636de/);
  assert.match(result.stdout, /200 in 7 ms/);
  assert.match(result.stdout, /rate limit {2}119 of 120 left, reset in 60 s/);
  assert.match(result.stdout, /signed in {3}no/);
});

test('ping --json, and a warning when header and answer disagree', async () => {
  const result = await run(['ping', 'https://www.example.com', '--json'], {
    answers: [{ body: { data: { siteaccess: { name: 'site', languages: ['eng-US'], schemaHash: 'aaa' } } }, headers: siteHeaders }],
  });
  const parsed = JSON.parse(result.stdout) as Record<string, unknown>;
  assert.deepEqual(parsed, {
    url: 'https://www.example.com/api/graphql',
    siteaccess: 'site',
    languages: ['eng-US'],
    schemaHash: '19deb36636de',
    status: 200,
    durationMs: 7,
    requestId: 'abc123',
    rateLimit: { limit: 120, remaining: 119, resetSeconds: 60 },
    signedIn: false,
  });
  const human = await run(['ping', 'https://www.example.com'], {
    answers: [{ body: { data: { siteaccess: { name: 'site', languages: [], schemaHash: 'aaa' } } }, headers: siteHeaders }],
  });
  assert.match(human.stdout, /warning: the header says schema 19deb36636de, the answer aaa/);
});

test('a key comes from --key-file or EXPONENTIAL_API_KEY and is sent as a bearer token', async () => {
  const answer = (): FakeAnswer => ({ body: { data: { siteaccess: null } } });
  const fromFile = await run(['ping', 'https://www.example.com', '--key-file', 'key.txt'], { answers: [answer()], files: { 'key.txt': 'expk_1_secret\n' } });
  assert.equal(headersOf(fromFile.calls[0])['Authorization'], 'Bearer expk_1_secret');
  assert.match(fromFile.stdout, /signed in {3}yes/);
  assert.equal(fromFile.stdout.includes('expk_1_secret'), false, 'the key is never printed');
  const fromEnv = await run(['ping', 'https://www.example.com'], { answers: [answer()], env: { EXPONENTIAL_API_KEY: 'expk_2_s' } });
  assert.equal(headersOf(fromEnv.calls[0])['Authorization'], 'Bearer expk_2_s');
  const bad = await run(['ping', 'https://www.example.com', '--key-file', 'key.txt'], { files: { 'key.txt': 'not-a-key' } });
  assert.equal(bad.code, 2);
  assert.match(bad.stderr, /not an Exponential API key/);
  assert.equal(bad.stderr.includes('not-a-key'), false);
  const plain = await run(['ping', 'http://www.example.com'], { env: { EXPONENTIAL_API_KEY: 'expk_2_s' } });
  assert.equal(plain.code, 2, 'no key over plain http');
  assert.equal(plain.calls.length, 0);
});

test('query: data, cache tags, cache state, rate limit; variables as variables', async () => {
  const result = await run(
    ['query', 'https://www.example.com', '--query', 'query Q($id: Int) { node(id: $id) { name } }', '--variables', '{"id": 2}', '--operation-name', 'Q'],
    { answers: [{ body: { data: { node: { name: 'Home' } } }, headers: { ...siteHeaders, 'X-Exponential-Cache-Tags': 'ez-all c2 p2', 'X-GraphQL-Cache': 'MISS' } }] },
  );
  assert.equal(result.code, 0, result.stderr);
  const body = bodyOf(result.calls[0]);
  assert.deepEqual(body.variables, { id: 2 });
  assert.equal(body.operationName, 'Q');
  assert.match(result.stdout, /"name": "Home"/);
  assert.match(result.stdout, /cache tags {2}ez-all c2 p2/);
  assert.match(result.stdout, /cache {7}MISS/);
  assert.match(result.stdout, /request id {2}abc123/);
});

test('query --file --json, and errors exit 1 with their codes', async () => {
  const result = await run(['query', 'https://www.example.com', '--file', 'q.graphql', '--json'], {
    files: { 'q.graphql': '{ node(id: 1) { name } }' },
    answers: [{ body: { data: { node: null }, errors: [{ message: 'Not allowed', extensions: { code: 'FORBIDDEN' } }] }, headers: siteHeaders }],
  });
  assert.equal(result.code, 1);
  const parsed = JSON.parse(result.stdout) as { data: unknown; errors: unknown[]; cacheTags: string[]; status: number };
  assert.deepEqual(parsed.data, { node: null });
  assert.equal(parsed.errors.length, 1);
  assert.equal(parsed.status, 200);
  assert.equal(bodyOf(result.calls[0]).query, '{ node(id: 1) { name } }');
  const human = await run(['query', 'https://www.example.com', '--query', '{ x }'], {
    answers: [{ body: { data: null, errors: [{ message: 'Not allowed', extensions: { code: 'FORBIDDEN' } }] } }],
  });
  assert.match(human.stdout, /error {7}FORBIDDEN: Not allowed/);
});

test('query usage errors', async () => {
  assert.equal((await run(['query', 'https://www.example.com'])).code, 2);
  assert.equal((await run(['query', 'https://www.example.com', '--query', '{a}', '--file', 'f'])).code, 2);
  const notJson = await run(['query', 'https://www.example.com', '--query', '{a}', '--variables', '{nope']);
  assert.equal(notJson.code, 2);
  assert.match(notJson.stderr, /not JSON/);
  assert.equal((await run(['query', 'https://www.example.com', '--query', '{a}', '--variables', '[1]'])).code, 2);
  assert.equal((await run(['query', 'https://www.example.com', '--query', '{a}', '--timeout', 'soon'])).code, 2);
});

test('an HTTP failure exits 1 with the kind and request id', async () => {
  const result = await run(['query', 'https://www.example.com', '--query', '{ a }'], {
    answers: [{ status: 403, body: 'Forbidden', headers: { 'X-Request-Id': 'r403' } }],
  });
  assert.equal(result.code, 1);
  assert.match(result.stderr, /http: HTTP 403/);
  assert.match(result.stderr, /request id: r403/);
  const shield = await run(['query', 'https://www.example.com', '--query', '{ a }'], {
    answers: [{ status: 429, body: '', headers: { 'Request-Shield-Challenge': '1' } }],
  });
  assert.equal(shield.code, 1);
  assert.match(shield.stderr, /--key-file/);
});

test('tags: the cache tags of a node page', async () => {
  const result = await run(['tags', 'https://www.example.com', '/Fit-Healthy/', '--language', 'eng-GB'], {
    answers: [{ body: { data: { node: { id: 87, name: 'Fit & Healthy', url: '/Fit-Healthy' } } }, headers: { 'X-Exponential-Cache-Tags': 'ez-all c87 l89 p2' } }],
  });
  assert.equal(result.code, 0, result.stderr);
  const body = bodyOf(result.calls[0]);
  assert.equal(body.query, TAGS_DOCUMENT);
  assert.deepEqual(body.variables, { urlAlias: 'Fit-Healthy', language: 'eng-GB' }, 'the alias is a variable, never pasted in');
  assert.equal(result.stdout, 'Fit & Healthy (node 87, /Fit-Healthy)\nez-all\nc87\nl89\np2\n');
  const json = await run(['tags', 'https://www.example.com', '', '--json'], {
    answers: [{ body: { data: { node: { id: 2, name: 'Home', url: '/' } } }, headers: { 'X-Exponential-Cache-Tags': 'ez-all' } }],
  });
  assert.deepEqual(JSON.parse(json.stdout), { node: { id: 2, name: 'Home', url: '/' }, cacheTags: ['ez-all'], cacheState: null, requestId: null });
  const missing = await run(['tags', 'https://www.example.com', 'gone'], { answers: [{ body: { data: { node: null } } }] });
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /no node at "gone"/);
  assert.equal((await run(['tags', 'https://www.example.com'])).code, 2);
});

test('events: prints each event, stops after --max-events, resumes with Last-Event-ID', async () => {
  const stream = [
    ': subscribed\n\n',
    'event: next\nid: 4.1\ndata: {"data":{"contentEvents":{"id":"4.1","event":"publish","objectId":312}}}\n\n',
    'event: next\nid: 4.2\ndata: {"data":{"contentEvents":{"id":"4.2","event":"move","objectId":313}}}\n\n',
    'event: next\nid: 4.3\ndata: {"data":{"contentEvents":{"id":"4.3","event":"hide","objectId":314}}}\n\n',
  ];
  const result = await run(['events', 'https://www.example.com', '--last-event-id', '4.0', '--max-events', '2'], { answers: [{ stream }], env: { EXPONENTIAL_API_KEY: 'expk_1_s' } });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.calls[0]?.url, 'https://www.example.com/api/graphql/subscribe');
  assert.equal(headersOf(result.calls[0])['Last-Event-ID'], '4.0');
  assert.equal(headersOf(result.calls[0])['Authorization'], 'Bearer expk_1_s');
  assert.equal(bodyOf(result.calls[0]).query, EVENTS_DOCUMENT);
  const lines = result.stdout.trim().split('\n');
  assert.equal(lines.length, 2);
  assert.match(lines[0] ?? '', /^4\.1 {2}\{"contentEvents":/);
  assert.match(result.stderr, /resume with --last-event-id 4\.2/);
});

test('events --json reconnects after the stream ends and stops on the signal', async () => {
  const controller = new AbortController();
  const answers: FakeAnswer[] = [
    { stream: ['event: next\nid: 7\ndata: {"data":{"contentPublished":{"objectId":1}}}\n\n'] },
    { stream: ['event: next\nid: 8\ndata: {"data":{"contentPublished":{"objectId":2}}}\n\n', 'event: complete\ndata:\n\n'] },
  ];
  const result = await run(['events', 'https://www.example.com', '--query', 'subscription { contentPublished { objectId } }', '--json'], {
    answers,
    signal: controller.signal,
  });
  assert.equal(result.code, 0, result.stderr);
  assert.equal(result.calls.length, 2);
  assert.equal(headersOf(result.calls[1])['Last-Event-ID'], '7', 'the second connection resumes after the last id');
  const events = result.stdout.trim().split('\n').map((l) => JSON.parse(l) as { id: string });
  assert.deepEqual(events.map((e) => e.id), ['7', '8']);
  assert.equal(result.stderr, '', 'JSON output keeps stderr quiet');
  controller.abort();
  const stopped = await run(['events', 'https://www.example.com'], { answers: [], signal: controller.signal });
  assert.equal(stopped.code, 130, 'Ctrl+C exits with 130');
  assert.equal(stopped.calls.length, 0);
  assert.equal((await run(['events', 'https://www.example.com', '--max-events', '0'])).code, 2);
});

test('verify-webhook: a captured delivery is checked over its exact bytes', async () => {
  const body = '{"data":{"contentEvent":{"id":"1","event":"publish"}},"extensions":{"schema":"x"}}\n';
  const timestamp = '1700000000';
  const signature = await signWebhook('s3cret', timestamp, body);
  const files = { 'secret.txt': 's3cret\n' };
  const ok = await run(['verify-webhook', '--secret-file', 'secret.txt', '--timestamp', timestamp, '--signature', signature], { files, stdin: body, now: 1_700_000_010_000 });
  assert.equal(ok.code, 0, ok.stdout + ok.stderr);
  assert.match(ok.stdout, /valid/);
  const changed = await run(['verify-webhook', '--secret-file', 'secret.txt', '--timestamp', timestamp, '--signature', signature, '--json'], {
    files,
    stdin: body.trimEnd(),
    now: 1_700_000_010_000,
  });
  assert.equal(changed.code, 1);
  assert.deepEqual(JSON.parse(changed.stdout), { ok: false, reason: 'bad_signature' });
  const old = await run(['verify-webhook', '--secret-file', 'secret.txt', '--timestamp', timestamp, '--signature', signature], { files, stdin: body, now: 1_700_090_000_000 });
  assert.equal(old.code, 1);
  assert.match(old.stdout, /stale_timestamp.*--tolerance/);
  const tolerant = await run(['verify-webhook', '--secret-file', 'secret.txt', '--timestamp', timestamp, '--signature', signature, '--tolerance', '100000'], {
    files,
    stdin: body,
    now: 1_700_090_000_000,
  });
  assert.equal(tolerant.code, 0);
  assert.equal((await run(['verify-webhook', '--timestamp', timestamp, '--signature', signature], { stdin: body })).code, 2);
  assert.equal((await run(['verify-webhook', '--secret-file', 'secret.txt', '--tolerance', '-1'], { files, stdin: body })).code, 2);
  const missing = await run(['verify-webhook', '--secret-file', 'secret.txt'], { files, stdin: body });
  assert.equal(missing.code, 1);
  assert.match(missing.stdout, /missing/);
  const noFile = await run(['verify-webhook', '--secret-file', 'none.txt', '--timestamp', timestamp, '--signature', signature], { stdin: body });
  assert.equal(noFile.code, 1);
  assert.match(noFile.stderr, /ENOENT/);
});

test('any argument holding an API key is refused without echoing it', async () => {
  for (const argv of [
    ['query', 'https://www.example.com', '--query', '{ a(k: "expk_1_secret") }'],
    ['query', 'https://www.example.com', '--query', '{a}', '--variables', '{"x":"EXPK_9_zz"}'],
    ['ping', 'https://expk_1_secret.example.com'],
  ]) {
    const result = await run(argv);
    assert.equal(result.code, 2, argv.join(' '));
    assert.match(result.stderr, /holds an API key/);
    assert.equal(/expk_\d/i.test(result.stderr + result.stdout), false, 'the key is not echoed');
    assert.equal(result.calls.length, 0);
  }
});

test('extra positional arguments are refused', async () => {
  for (const argv of [
    ['ping', 'https://www.example.com', 'extra'],
    ['query', 'https://www.example.com', 'node', '--query', '{a}'],
    ['tags', 'https://www.example.com', 'a', 'b'],
    ['events', 'https://www.example.com', 'x'],
    ['verify-webhook', 'body.json', '--secret-file', 's'],
  ]) {
    const result = await run(argv);
    assert.equal(result.code, 2, argv.join(' '));
    assert.match(result.stderr, /takes (no|1|2) argument/);
    assert.equal(result.calls.length, 0);
  }
  assert.match((await run(['__proto__', 'x'])).stderr, /unknown command/);
  assert.match((await run(['toString'])).stderr, /unknown command/);
});

test('a key or secret file others can read gives a warning; a private one does not', async () => {
  const answers = (): FakeAnswer[] => [{ body: { data: { siteaccess: null } } }];
  const open = await run(['ping', 'https://www.example.com', '--key-file', 'key'], { answers: answers(), files: { key: 'expk_1_s' }, modes: { key: 0o100644 } });
  assert.equal(open.code, 0);
  assert.match(open.stderr, /warning: key can be read by other users \(mode 644\); chmod 600 it/);
  const group = await run(['ping', 'https://www.example.com', '--key-file', 'key'], { answers: answers(), files: { key: 'expk_1_s' }, modes: { key: 0o100640 } });
  assert.match(group.stderr, /mode 640/);
  const closed = await run(['ping', 'https://www.example.com', '--key-file', 'key'], { answers: answers(), files: { key: 'expk_1_s' }, modes: { key: 0o100600 } });
  assert.equal(closed.stderr, '');
  const windows = await run(['ping', 'https://www.example.com', '--key-file', 'key'], { answers: answers(), files: { key: 'expk_1_s' }, modes: {} });
  assert.equal(windows.stderr, '', 'no mode (Windows): no warning');
  const body = '{}';
  const signature = await signWebhook('s', '1700000000', body);
  const secret = await run(['verify-webhook', '--secret-file', 'sec', '--timestamp', '1700000000', '--signature', signature], {
    files: { sec: 's' },
    modes: { sec: 0o100604 },
    stdin: body,
    now: 1_700_000_000_000,
  });
  assert.equal(secret.code, 0);
  assert.match(secret.stderr, /warning: sec can be read by other users/);
});

test('verify-webhook with nothing piped in (a terminal) is a usage error, before reading anything', async () => {
  const result = await run(['verify-webhook', '--secret-file', 'sec', '--timestamp', '1', '--signature', 'sha256=00'], { files: { sec: 's' }, tty: true });
  assert.equal(result.code, 2);
  assert.match(result.stderr, /reads the body from stdin/);
});

test('Ctrl+C stops ping, query and tags (exit 130): the signal reaches the request', async () => {
  for (const argv of [
    ['ping', 'https://www.example.com'],
    ['query', 'https://www.example.com', '--query', '{ a }'],
    ['tags', 'https://www.example.com', ''],
  ]) {
    const controller = new AbortController();
    let seen: AbortSignal | null | undefined;
    const hanging: FetchLike = (_url, init) => {
      seen = init.signal;
      return new Promise<Response>((_resolve, reject) => {
        init.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
        setImmediate(() => controller.abort());
      });
    };
    const result = await run(argv, { fetch: hanging, signal: controller.signal });
    assert.ok(seen, 'fetch got a signal');
    assert.equal(result.code, 130, argv[0]);
    assert.match(result.stderr, /stopped/);
  }
});

test('events stopped by Ctrl+C in the middle of the feed exits 130 and says where to resume', async () => {
  const controller = new AbortController();
  const encoder = new TextEncoder();
  const fetch: FetchLike = async (_url, init) => {
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(encoder.encode('event: next\nid: 9\ndata: {"data":{"contentEvents":{"id":"9"}}}\n\n'));
        init.signal?.addEventListener('abort', () => stream.error(new Error('aborted')), { once: true });
        setTimeout(() => controller.abort(), 5);
      },
    });
    return new Response(body, { status: 200, headers: { 'Content-Type': 'text/event-stream' } });
  };
  const result = await run(['events', 'https://www.example.com'], { fetch, signal: controller.signal });
  assert.equal(result.code, 130);
  assert.match(result.stdout, /^9 {2}/);
  assert.match(result.stderr, /resume with --last-event-id 9/);
});

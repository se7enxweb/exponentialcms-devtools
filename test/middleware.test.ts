import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { apiKey, createClient, ExponentialGraphQLError, type RequestContext } from '@exponentialcms/client';
import { REDACTED, createDevtoolsStore, devtoolsMiddleware, documentHash, groupByComponent, isSecretName, metaOf, operationNameOf, redactVariables } from '../src/index.js';
import { fakeFetch } from './helpers.js';

const headers = {
  'X-Exponential-Cache-Tags': 'ez-all c87 ct43 p2',
  'X-GraphQL-Schema': '19deb36636de',
  'X-Request-Id': 'req-1',
  'X-GraphQL-Cache': 'hit',
  'X-RateLimit-Limit': '120',
  'X-RateLimit-Remaining': '117',
  'X-RateLimit-Reset': '46',
};

const fastRetry = { attempts: 3, baseDelayMs: 1, maxDelayMs: 5 };

test('documentHash is the first 16 hex digits of the SHA-256', async () => {
  const text = '{ node(id: 2) { name } }';
  assert.equal(await documentHash(text), createHash('sha256').update(text).digest('hex').slice(0, 16));
});

test('records a request: operation, hash, status, tags, schema, request id, cache state, rate limit', async () => {
  let clock = 100;
  const devtools = devtoolsMiddleware({ now: () => clock });
  const { fetch } = fakeFetch([{ body: { data: { node: { name: 'Home' } } }, headers }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools], auth: apiKey('expk_1_secret') });
  const doc = 'query Page($id: Int) { node(id: $id) { name } }';
  clock = 150;
  await client.execute(doc, { id: 2, password: 'hunter2' }, { operationName: 'Page' });
  const [entry] = devtools.store.snapshot().entries;
  assert.ok(entry);
  assert.equal(entry.operationName, 'Page');
  assert.equal(entry.documentHash, await documentHash(doc));
  assert.equal(entry.method, 'POST');
  assert.equal(entry.endpoint, 'https://www.example.com/api/graphql');
  assert.equal(entry.state, 'done');
  assert.equal(entry.status, 200);
  assert.equal(typeof entry.durationMs, 'number');
  assert.deepEqual(entry.cacheTags, ['ez-all', 'c87', 'ct43', 'p2']);
  assert.equal(entry.schemaHash, '19deb36636de');
  assert.equal(entry.requestId, 'req-1');
  assert.equal(entry.cacheState, 'HIT');
  assert.deepEqual(entry.rateLimit, { limit: 120, remaining: 117, resetSeconds: 46 });
  assert.equal(entry.retries, 0);
  assert.equal('variables' in entry, false, 'no variables unless captureVariables');
  assert.equal(JSON.stringify(devtools.store.snapshot()).includes('expk_'), false, 'the key is never recorded');
  assert.equal(JSON.stringify(devtools.store.snapshot()).includes('hunter2'), false);
  assert.equal(devtools.store.snapshot().schemaHash, '19deb36636de');
});

test('captureVariables records variables with secrets redacted', async () => {
  const devtools = devtoolsMiddleware({ captureVariables: true, redactWords: ['pin'] });
  const { fetch } = fakeFetch([{ body: { data: {} } }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools] });
  await client.execute('mutation Login($input: LoginInput) { login(input: $input) { ok } }', {
    input: { login: 'ann', password: 'hunter2', apiKey: 'k', accessToken: 't', clientSecret: 's', pin: '1234', keywords: ['a'] },
    note: 'expk_1_abc',
  });
  const entry = devtools.store.snapshot().entries[0];
  assert.deepEqual(entry?.variables, {
    input: { login: 'ann', password: REDACTED, apiKey: REDACTED, accessToken: REDACTED, clientSecret: REDACTED, pin: REDACTED, keywords: REDACTED },
    note: REDACTED,
  });
});

test('a GET (persisted query) records the persisted id and its variables from the address', async () => {
  const devtools = devtoolsMiddleware({ captureVariables: true });
  const { fetch } = fakeFetch([{ body: { data: { articles: [] } }, headers: { 'X-GraphQL-Cache': 'BYPASS' } }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools] });
  await client.persisted('articles', { limit: 3, token: 'abc' });
  const entry = devtools.store.snapshot().entries[0];
  assert.equal(entry?.method, 'GET');
  assert.equal(entry?.persistedId, 'articles');
  assert.equal(entry?.documentHash, undefined);
  assert.equal(entry?.endpoint, 'https://www.example.com/api/graphql', 'the address without its query string');
  assert.deepEqual(entry?.variables, { limit: 3, token: REDACTED });
  assert.equal(entry?.cacheState, 'BYPASS');
});

test('a retry updates the same entry: retries counted, one entry', async () => {
  const devtools = devtoolsMiddleware();
  const { fetch, calls } = fakeFetch([
    { status: 503, body: 'busy' },
    { fail: new Error('reset') },
    { body: { data: { ok: true } }, headers },
  ]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools], retry: fastRetry });
  await client.request('{ ok }');
  assert.equal(calls.length, 3);
  const snap = devtools.store.snapshot();
  assert.equal(snap.entries.length, 1);
  assert.equal(snap.entries[0]?.retries, 2);
  assert.equal(snap.entries[0]?.state, 'done');
  assert.equal(snap.entries[0]?.errorKind, undefined, 'a successful retry clears the error');
});

test('two independent requests with the same document are two entries', async () => {
  const devtools = devtoolsMiddleware();
  const { fetch } = fakeFetch([{ body: { data: {} } }, { body: { data: {} } }, { body: { data: {} } }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools] });
  await Promise.all([client.request('{ a }'), client.request('{ a }')]);
  await client.request('{ a }');
  assert.equal(devtools.store.snapshot().entries.length, 3);
});

test('a GraphQL error records its codes; a network error its kind and duration', async () => {
  let clock = 0;
  // each reading of the clock is 5 ms later
  const devtools = devtoolsMiddleware({ now: () => (clock += 5) });
  const { fetch } = fakeFetch([
    { body: { errors: [{ message: 'no', extensions: { code: 'FORBIDDEN' } }, { message: 'x' }] }, headers: { 'X-Request-Id': 'r9' } },
    { fail: new Error('offline') },
  ]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools], retry: false });
  await assert.rejects(client.request('{ secret }'), ExponentialGraphQLError);
  await assert.rejects(client.request('{ other }'));
  const [graphql, network] = devtools.store.snapshot().entries;
  assert.equal(graphql?.state, 'error');
  assert.equal(graphql?.status, 200);
  assert.equal(graphql?.errorKind, 'graphql');
  assert.deepEqual(graphql?.errorCodes, ['FORBIDDEN', 'UNKNOWN']);
  assert.equal(graphql?.requestId, 'r9');
  assert.equal(network?.errorKind, 'network');
  assert.equal(network?.status, undefined);
  assert.equal(network?.durationMs, 5, 'from the start of the attempt to the error');
  assert.match(network?.errorMessage ?? '', /offline/);
});

test('a 429 is recorded as rate-limited with its status', async () => {
  const devtools = devtoolsMiddleware();
  const { fetch } = fakeFetch([{ status: 429, body: '', headers: { 'Retry-After': '120', 'X-RateLimit-Remaining': '0', 'X-RateLimit-Limit': '120' } }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools], retry: fastRetry });
  await assert.rejects(client.request('{ a }'));
  const entry = devtools.store.snapshot().entries[0];
  assert.equal(entry?.status, 429);
  assert.equal(entry?.errorKind, 'rate-limited');
  assert.deepEqual(entry?.rateLimit, { limit: 120, remaining: 0, resetSeconds: undefined });
});

test('a schema that changes between answers adds a warning event', async () => {
  const devtools = devtoolsMiddleware();
  const { fetch } = fakeFetch([
    { body: { data: {} }, headers: { 'X-GraphQL-Schema': 'aaa' } },
    { body: { data: {} }, headers: { 'X-GraphQL-Schema': 'bbb' } },
  ]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools] });
  await client.request('{ a }');
  await client.request('{ b }');
  const events = devtools.store.snapshot().events;
  assert.equal(events.length, 1);
  assert.equal(events[0]?.type, 'schema-changed');
  assert.equal(events[0]?.level, 'warning');
});

test('noteResult adds the codes of a partial answer', async () => {
  const devtools = devtoolsMiddleware();
  const { fetch } = fakeFetch([{ body: { data: { a: 1 }, errors: [{ message: 'n', extensions: { code: 'NOT_FOUND' } }] }, headers: { 'X-Request-Id': 'p1' } }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools] });
  const result = await client.execute('{ a b }', undefined, { allowPartial: true });
  assert.equal(devtools.store.snapshot().entries[0]?.state, 'done');
  devtools.noteResult(result);
  devtools.noteResult({ requestId: undefined, errors: [{}] });
  devtools.noteResult({ requestId: 'p1', errors: [] });
  const entry = devtools.store.snapshot().entries[0];
  assert.equal(entry?.state, 'error');
  assert.deepEqual(entry?.errorCodes, ['NOT_FOUND']);
});

test('a shared store collects several clients; multipart requests are recorded from their operations', async () => {
  const store = createDevtoolsStore();
  const one = devtoolsMiddleware({ store, captureVariables: true });
  const { fetch } = fakeFetch([{ body: { data: {} } }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [one] });
  const file = new Blob(['hello'], { type: 'text/plain' });
  await client.execute('mutation Up($file: Upload) { upload(file: $file) { id } }', { file, secret: 'x' }, { operationName: 'Up' });
  const entry = store.snapshot().entries[0];
  assert.equal(entry?.operationName, 'Up');
  assert.equal(entry?.documentHash, await documentHash('mutation Up($file: Upload) { upload(file: $file) { id } }'));
  assert.deepEqual(entry?.variables, { file: null, secret: REDACTED });
});

test('isSecretName and redactVariables', () => {
  const secret = [
    'token', 'apiKey', 'api_key', 'apikey', 'X-Api-Key', 'accessToken', 'PASSWORD', 'clientSecret', 'authorization', 'sessionCookie',
    'privateKey', 'auth', 'AuthHeader', 'sid', 'SESSIONID', 'session', 'jwt', 'idJwt', 'pass', 'passphrase', 'pwd', 'otp', 'otpCode',
    'pin', 'PIN', 'signature', 'refresh', 'refreshToken', 'credentials', 'keywords',
  ];
  for (const name of secret) {
    assert.equal(isSecretName(name), true, name);
  }
  for (const name of ['id', 'name', 'limit', 'offset', 'language', 'urlAlias', 'parentId', 'classes', 'sortField']) {
    assert.equal(isSecretName(name), false, name);
  }
  assert.equal(isSecretName('iban', ['IBAN']), true, 'extra words, any case');
  assert.equal(isSecretName('iban', ['']), false, 'an empty extra word matches nothing');
  const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.c2ln';
  assert.deepEqual(
    redactVariables([{ note: 'Bearer abc' }, 'expk_1_x', 'EXPK_2_y', { text: jwt }, 'eyJ not a token', 3, null]),
    [{ note: REDACTED }, REDACTED, REDACTED, { text: REDACTED }, 'eyJ not a token', 3, null],
  );
  let deep: unknown = 'leaf';
  for (let i = 0; i < 30; i++) {
    deep = { next: deep };
  }
  assert.ok(JSON.stringify(redactVariables(deep)).includes(REDACTED), 'very deep values are cut');
  assert.equal(redactVariables(new Blob(['x'])), '[file]');
});

test('operationNameOf reads the first operation, skipping comments, strings, arguments and fragments', () => {
  assert.equal(operationNameOf('query Page($id: Int) { node(id: $id) { name } }'), 'Page');
  assert.equal(operationNameOf('# query Fake\nfragment F on Node { query name }\nmutation Save { save(text: "query X") { ok } }'), 'Save');
  assert.equal(operationNameOf('subscription Feed { contentEvents { id } }'), 'Feed');
  assert.equal(operationNameOf('{ node(id: 2) { name } }'), undefined);
  assert.equal(operationNameOf('fragment queryable on Node { id } query Real { a }'), 'Real');
  assert.equal(operationNameOf('query { a } query Second { b }'), undefined, 'the first operation is anonymous');
});

test('without an operationName option, the name comes from the document', async () => {
  const devtools = devtoolsMiddleware();
  const { fetch } = fakeFetch([{ body: { data: {} } }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools] });
  await client.request('query Menu { node(id: 2) { name } }');
  assert.equal(devtools.store.snapshot().entries[0]?.operationName, 'Menu');
});

test('a "__proto__" or "constructor" key never changes a prototype', () => {
  const parsed = JSON.parse('{"__proto__": {"polluted": true, "password": "x"}, "constructor": {"prototype": {"bad": 1}}, "a": 1}') as unknown;
  const copy = redactVariables(parsed) as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(copy), Object.prototype);
  assert.equal((copy as { polluted?: unknown }).polluted, undefined, 'not inherited through a changed prototype');
  assert.deepEqual(Object.keys(copy), ['__proto__', 'constructor', 'a']);
  assert.deepEqual(Object.getOwnPropertyDescriptor(copy, '__proto__')?.value, { polluted: true, password: REDACTED });
  assert.equal(({} as { polluted?: unknown }).polluted, undefined, 'Object.prototype untouched');
});

test('a "__proto__" variable sent by a client is recorded as data only', async () => {
  const devtools = devtoolsMiddleware({ captureVariables: true });
  const { fetch } = fakeFetch([{ body: { data: {} } }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools] });
  const variables = JSON.parse('{"__proto__": {"x": 1}}') as Record<string, unknown>;
  await client.execute('query ($x: Int) { a }', variables);
  const recorded = devtools.store.snapshot().entries[0]?.variables as Record<string, unknown>;
  assert.equal(Object.getPrototypeOf(recorded), Object.prototype);
  assert.ok(Object.hasOwn(recorded, '__proto__'));
});

test('the request body is never kept: only its hash links retries', async () => {
  const devtools = devtoolsMiddleware();
  const { fetch } = fakeFetch([{ status: 503, body: '' }, { body: { data: {} } }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools], retry: fastRetry });
  await client.request('query ($p: String) { login(password: $p) { ok } }', { p: 'hunter2-secret' });
  const snap = devtools.store.snapshot();
  assert.equal(snap.entries.length, 1);
  assert.equal(snap.entries[0]?.retries, 1);
  assert.equal(JSON.stringify(snap).includes('hunter2-secret'), false);
});

test('retries are credited to the request that failed, not to a later one with the same text', async () => {
  const devtools = devtoolsMiddleware();
  // request A fails for good (one attempt), then request B with the same text fails once and is retried
  const { fetch } = fakeFetch([{ status: 503, body: '' }, { status: 503, body: '' }, { body: { data: {} } }]);
  const noRetry = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools], retry: false });
  const withRetry = noRetry.with({ retry: fastRetry });
  await assert.rejects(noRetry.request('{ same }'));
  await withRetry.request('{ same }');
  const [a, b] = devtools.store.snapshot().entries;
  assert.equal(a?.retries, 0);
  assert.equal(a?.state, 'error');
  assert.equal(b?.retries, 1, 'the retry belongs to B');
  assert.equal(b?.state, 'done');
});

test('concurrent requests with the same text that are both retried keep one entry each', async () => {
  const devtools = devtoolsMiddleware();
  const { fetch } = fakeFetch([{ status: 503, body: '' }, { status: 503, body: '' }, { body: { data: {} } }, { body: { data: {} } }]);
  const client = createClient({ url: 'https://www.example.com', fetch, middleware: [devtools], retry: fastRetry });
  await Promise.all([client.request('{ twin }'), client.request('{ twin }')]);
  const entries = devtools.store.snapshot().entries;
  assert.equal(entries.length, 2);
  assert.deepEqual(entries.map((e) => [e.state, e.retries]), [['done', 1], ['done', 1]]);
});

function context(meta: unknown, query = 'query List { a }'): RequestContext {
  return {
    url: 'https://www.example.com/api/graphql',
    method: 'POST',
    headers: {},
    body: JSON.stringify({ query }),
    attempt: 1,
    operationName: undefined,
    meta,
  } as RequestContext;
}

test('meta.component and meta.label are recorded with the request', async () => {
  const devtools = devtoolsMiddleware();
  const first = context({ component: 'ArticleList', label: 'news', other: 'ignored' });
  await devtools.onRequest?.(first);
  await devtools.onResponse?.({ request: first, status: 200, headers: new Headers(headers), durationMs: 4 });
  const second = context(undefined, 'query Menu { b }');
  await devtools.onRequest?.(second);
  const [a, b] = devtools.store.snapshot().entries;
  assert.equal(a?.component, 'ArticleList');
  assert.equal(a?.label, 'news');
  assert.equal(a?.requestId, 'req-1');
  assert.equal(JSON.stringify(a).includes('ignored'), false, 'only component and label');
  assert.equal(b && 'component' in b, false, 'a request without meta has no component');
  const [group] = groupByComponent(devtools.store);
  assert.equal(group?.component, 'ArticleList');
  assert.deepEqual(group?.cacheTags, ['ez-all', 'c87', 'ct43', 'p2']);
  assert.equal(group?.lastRequestId, 'req-1');
});

test('metaOf keeps non-empty strings only, cuts long ones and hides credentials', () => {
  assert.deepEqual(metaOf({ meta: { component: ' Menu ', label: '' } }), { component: 'Menu' });
  assert.deepEqual(metaOf({ meta: { component: 5, label: ['x'] } }), {});
  assert.deepEqual(metaOf({ meta: 'Menu' }), {});
  assert.deepEqual(metaOf({}), {});
  assert.equal(metaOf({ meta: { component: 'x'.repeat(500) } }).component?.length, 120);
  assert.deepEqual(metaOf({ meta: { label: 'expk_1_secret' } }), { label: REDACTED });
});

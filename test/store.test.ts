import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createDevtoolsStore, groupByComponent, summarize, type DevtoolsEntryInit } from '../src/index.js';

function init(patch: Partial<DevtoolsEntryInit> = {}): DevtoolsEntryInit {
  return {
    startedAt: 1000,
    state: 'done',
    method: 'POST',
    endpoint: 'https://www.example.com/api/graphql',
    operationName: undefined,
    documentHash: 'abcdef0123456789',
    persistedId: undefined,
    status: 200,
    durationMs: 10,
    retries: 0,
    cacheTags: [],
    schemaHash: undefined,
    requestId: undefined,
    cacheState: undefined,
    rateLimit: { limit: undefined, remaining: undefined, resetSeconds: undefined },
    errorKind: undefined,
    errorCodes: [],
    errorMessage: undefined,
    ...patch,
  };
}

test('the ring buffer keeps the newest entries and counts the dropped ones', () => {
  const store = createDevtoolsStore({ limit: 3 });
  for (let i = 0; i < 5; i++) {
    store.add(init({ operationName: `Op${i}` }));
  }
  const snap = store.snapshot();
  assert.deepEqual(snap.entries.map((e) => e.operationName), ['Op2', 'Op3', 'Op4']);
  assert.deepEqual(snap.entries.map((e) => e.id), [3, 4, 5]);
  assert.equal(snap.dropped, 2);
  assert.equal(snap.limit, 3);
  assert.equal(store.update(1, { status: 500 }), false, 'a dropped entry cannot be updated');
  assert.equal(store.get(1), undefined);
});

test('invalid limits fall back to the defaults', () => {
  assert.equal(createDevtoolsStore({ limit: 0 }).limit, 200);
  assert.equal(createDevtoolsStore({ limit: 2.5 }).limit, 200);
  const store = createDevtoolsStore({ eventLimit: 2 });
  for (let i = 0; i < 4; i++) {
    store.addEvent({ level: 'info', type: 'note', message: `m${i}`, time: i });
  }
  assert.deepEqual(store.snapshot().events.map((e) => e.message), ['m2', 'm3']);
});

test('snapshots are copies: changing one changes nothing in the store', () => {
  const store = createDevtoolsStore();
  const id = store.add(init({ cacheTags: ['c1'] }));
  const snap = store.snapshot();
  (snap.entries[0]?.cacheTags as string[]).push('x');
  assert.deepEqual(store.get(id)?.cacheTags, ['c1']);
  const got = store.get(id);
  (got?.cacheTags as string[]).push('y');
  assert.deepEqual(store.get(id)?.cacheTags, ['c1']);
});

test('subscribe sees every change, unsubscribe stops it, a throwing listener breaks nothing', () => {
  const store = createDevtoolsStore();
  const seen: number[] = [];
  store.subscribe(() => {
    throw new Error('broken listener');
  });
  const stop = store.subscribe((s) => seen.push(s.entries.length));
  const id = store.add(init());
  store.update(id, { status: 404 });
  stop();
  store.add(init());
  assert.deepEqual(seen, [1, 1]);
});

test('a changed schema hash adds a warning; the first one does not', () => {
  const store = createDevtoolsStore({ now: () => 42 });
  store.noteSchemaHash(undefined);
  store.noteSchemaHash('aaa');
  store.noteSchemaHash('aaa');
  assert.equal(store.snapshot().events.length, 0);
  store.noteSchemaHash('bbb');
  const snap = store.snapshot();
  assert.equal(snap.schemaHash, 'bbb');
  assert.equal(snap.events.length, 1);
  assert.deepEqual({ ...snap.events[0] }, {
    level: 'warning',
    type: 'schema-changed',
    message: 'The schema changed from aaa to bbb: regenerate types and persisted queries, reload the app',
    previous: 'aaa',
    current: 'bbb',
    time: 42,
  });
});

test('clear forgets entries, events, the schema hash and the dropped count', () => {
  const store = createDevtoolsStore({ limit: 1 });
  store.add(init());
  store.add(init());
  store.noteSchemaHash('a');
  store.noteSchemaHash('b');
  store.clear();
  const snap = store.snapshot();
  assert.deepEqual([snap.entries.length, snap.events.length, snap.schemaHash, snap.dropped], [0, 0, undefined, 0]);
});

test('findByRequestId returns the most recent match', () => {
  const store = createDevtoolsStore();
  store.add(init({ requestId: 'r1', operationName: 'A' }));
  store.add(init({ requestId: 'r1', operationName: 'B' }));
  assert.equal(store.findByRequestId('r1')?.operationName, 'B');
  assert.equal(store.findByRequestId('nope'), undefined);
});

test('summarize: slowest, most frequent tags, error codes, operations, cache states', () => {
  const store = createDevtoolsStore();
  store.add(init({ operationName: 'Page', durationMs: 30, cacheTags: ['ez-all', 'c1', 'c1'], cacheState: 'HIT', schemaHash: 's1' }));
  store.add(init({ operationName: 'Page', durationMs: 50, cacheTags: ['ez-all', 'c2'], cacheState: 'MISS', schemaHash: 's1' }));
  store.add(init({ operationName: 'Menu', durationMs: 5, cacheTags: ['ez-all'], schemaHash: 's2', retries: 2 }));
  store.add(init({ state: 'error', durationMs: 7, errorKind: 'graphql', errorCodes: ['FORBIDDEN', 'NOT_FOUND'] }));
  store.add(init({ state: 'error', durationMs: 900, errorKind: 'network', documentHash: undefined, persistedId: 'articles' }));
  store.add(init({ state: 'pending', durationMs: undefined }));
  const summary = summarize(store, { top: 2 });
  assert.equal(summary.count, 6);
  assert.equal(summary.pending, 1);
  assert.equal(summary.errors, 2);
  assert.equal(summary.retries, 2);
  assert.deepEqual(summary.slowest.map((e) => e.durationMs), [900, 50]);
  assert.deepEqual(summary.tags, [{ tag: 'ez-all', count: 3 }, { tag: 'c1', count: 1 }], 'a tag counts once per request');
  assert.deepEqual(summary.errorCodes, [{ code: 'FORBIDDEN', count: 1 }, { code: 'NOT_FOUND', count: 1 }]);
  assert.deepEqual(summary.operations[0], { name: 'Page', count: 2, averageMs: 40 });
  assert.ok(summary.operations.some((o) => o.name === 'articles'));
  assert.ok(summary.operations.some((o) => o.name === 'abcdef0123456789' && o.count === 2 && o.averageMs === 7));
  assert.deepEqual(summary.cacheStates, { HIT: 1, MISS: 1 });
  assert.deepEqual(summary.schemaHashes, ['s1', 's2']);
  assert.equal(summary.averageMs, Math.round((30 + 50 + 5 + 7 + 900) / 5));
  const fromSnapshot = summarize(store.snapshot());
  assert.equal(fromSnapshot.errorCodes.find((c) => c.code === 'network')?.count, 1, 'an error without a code counts by kind');
});

test('summarize of an empty store', () => {
  const summary = summarize(createDevtoolsStore());
  assert.deepEqual([summary.count, summary.slowest.length, summary.tags.length, summary.averageMs], [0, 0, 0, undefined]);
});

test('groupByComponent: per component its requests, the union of tags, schema hashes, last request id, errors', () => {
  const store = createDevtoolsStore();
  store.add(init({ component: 'ArticleList', label: 'news', durationMs: 20, cacheTags: ['ez-all', 'c1'], schemaHash: 's1', requestId: 'r1' }));
  store.add(init({ component: 'Menu', cacheTags: ['ez-all', 'p2'], schemaHash: 's1', requestId: 'r2' }));
  store.add(init({ component: 'ArticleList', durationMs: 40, cacheTags: ['c1', 'c2'], schemaHash: 's2', requestId: 'r3', retries: 1 }));
  store.add(init({ component: 'ArticleList', state: 'error', durationMs: 5, errorKind: 'graphql', errorCodes: ['FORBIDDEN'], errorMessage: 'no access' }));
  store.add(init({ cacheTags: ['x'], requestId: 'r5' }));
  store.add(init({ component: 'Menu', state: 'pending', durationMs: undefined }));
  const groups = groupByComponent(store);
  assert.deepEqual(groups.map((g) => g.component), ['Menu', 'ArticleList', undefined], 'most recent first, unnamed last');
  const list = groups[1];
  assert.ok(list);
  assert.deepEqual(list.entryIds, [1, 3, 4]);
  assert.equal(list.count, 3);
  assert.equal(list.errors, 1);
  assert.equal(list.retries, 1);
  assert.deepEqual(list.cacheTags, ['ez-all', 'c1', 'c2']);
  assert.deepEqual(list.schemaHashes, ['s1', 's2']);
  assert.equal(list.lastRequestId, 'r3', 'the newest answer that had one');
  assert.deepEqual(list.labels, ['news']);
  assert.deepEqual(list.errorCodes, [{ code: 'FORBIDDEN', count: 1 }]);
  assert.equal(list.lastError, 'no access');
  assert.equal(list.averageMs, Math.round((20 + 40 + 5) / 3));
  const menu = groups[0];
  assert.equal(menu?.pending, 1);
  assert.equal(menu?.averageMs, 10);
  assert.deepEqual(groups[2]?.cacheTags, ['x']);
  assert.deepEqual(summarize(store.snapshot()).components, groups, 'summarize carries the same groups');
  assert.deepEqual(groupByComponent(createDevtoolsStore()), []);
});

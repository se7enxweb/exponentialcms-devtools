/**
 * The devtools store: a bounded ring buffer of the requests a client sent, the warnings seen on the way (a schema
 * that changed under a running app), and a summary of both. No dependency, no DOM: it works in Node, edge runtimes
 * and browsers alike.
 */

/**
 * The rate-limit headers of an answer (X-RateLimit-Limit, -Remaining, -Reset).
 *
 * @example
 * ```ts
 * import { createDevtoolsStore } from '@exponentialcms/devtools';
 *
 * const store = createDevtoolsStore();
 * const last = store.snapshot().entries.at(-1);
 * if (last?.rateLimit.remaining === 0) console.warn(`rate limited for ${last.rateLimit.resetSeconds ?? '?'} s`);
 * ```
 */
export interface DevtoolsRateLimit {
  limit: number | undefined;
  remaining: number | undefined;
  resetSeconds: number | undefined;
}

/**
 * One request as the devtools recorded it.
 *
 * @example
 * ```ts
 * import type { DevtoolsEntry } from '@exponentialcms/devtools';
 *
 * function line(entry: Readonly<DevtoolsEntry>): string {
 *   return `${entry.operationName ?? entry.documentHash ?? '?'} ${entry.status ?? '-'} ${entry.durationMs ?? '-'} ms`;
 * }
 * devtools.store.snapshot().entries.forEach((e) => console.log(line(e)));
 * ```
 */
export interface DevtoolsEntry {
  /** Increasing number of the entry in this store. */
  id: number;
  /** When the first attempt started (epoch milliseconds). */
  startedAt: number;
  /** pending until an answer or an error arrives. */
  state: 'pending' | 'done' | 'error';
  method: 'GET' | 'POST';
  /** The end point, without the query string (a GET carries the document there). */
  endpoint: string;
  operationName: string | undefined;
  /** The first 16 hex digits of the SHA-256 of the document text; undefined for a persisted query. */
  documentHash: string | undefined;
  /** The name or hash of a persisted query. */
  persistedId: string | undefined;
  /** The variables, only with captureVariables: true, secrets replaced by "[redacted]". */
  variables?: unknown;
  status: number | undefined;
  /** Milliseconds of the last attempt (as the client measured it), or until the error. */
  durationMs: number | undefined;
  /** Attempts after the first one (network errors, 5xx, 429, a 401 with fresh credentials). */
  retries: number;
  cacheTags: string[];
  schemaHash: string | undefined;
  requestId: string | undefined;
  /** HIT, MISS or BYPASS (header X-GraphQL-Cache), when the server says. */
  cacheState: string | undefined;
  rateLimit: DevtoolsRateLimit;
  /** The kind of the client error: graphql, http, rate-limited, network, timeout ... */
  errorKind: string | undefined;
  /** The extensions.code of each GraphQL error (FORBIDDEN, NOT_FOUND ...). */
  errorCodes: string[];
  errorMessage: string | undefined;
  /** The component that asked (`meta.component` of the request: `useQuery(doc, vars, { devtoolsLabel })`). */
  component?: string;
  /** A free label of the request (`meta.label`). */
  label?: string;
}

/**
 * Something worth a look that is not a single request: a schema that changed under a running app, a cleared log.
 *
 * @example
 * ```ts
 * for (const event of devtools.store.snapshot().events) {
 *   if (event.type === 'schema-changed') console.warn(event.message);
 * }
 * ```
 */
export interface DevtoolsEvent {
  time: number;
  level: 'info' | 'warning';
  type: 'schema-changed' | 'cleared' | string;
  message: string;
  previous?: string;
  current?: string;
}

/**
 * A copy of the store's state at one moment.
 *
 * @example
 * ```ts
 * const { entries, dropped, limit, schemaHash } = devtools.store.snapshot();
 * console.log(`${entries.length} of ${limit} kept, ${dropped} dropped, schema ${schemaHash ?? 'unknown'}`);
 * ```
 */
export interface DevtoolsSnapshot {
  /** Oldest first. */
  entries: readonly Readonly<DevtoolsEntry>[];
  events: readonly Readonly<DevtoolsEvent>[];
  /** The schema hash of the last answer that carried one. */
  schemaHash: string | undefined;
  /** Entries pushed out of the ring buffer since the last clear(). */
  dropped: number;
  /** The size of the ring buffer. */
  limit: number;
}

/**
 * A function that the store calls with a fresh snapshot after every change (see `DevtoolsStore.subscribe`).
 *
 * @example
 * ```ts
 * import type { DevtoolsListener } from '@exponentialcms/devtools';
 *
 * const log: DevtoolsListener = (snapshot) => console.log(`${snapshot.entries.length} requests`);
 * const stop = devtools.store.subscribe(log);
 * stop();
 * ```
 */
export type DevtoolsListener = (snapshot: DevtoolsSnapshot) => void;

/**
 * Options of {@link createDevtoolsStore}.
 *
 * @example
 * ```ts
 * import { createDevtoolsStore, type DevtoolsStoreOptions } from '@exponentialcms/devtools';
 *
 * const options: DevtoolsStoreOptions = { limit: 500, eventLimit: 20 };
 * const store = createDevtoolsStore(options);
 * ```
 */
export interface DevtoolsStoreOptions {
  /** How many requests to keep (default 200; the oldest go first). */
  limit?: number;
  /** How many events to keep (default 50). */
  eventLimit?: number;
  /** Now in milliseconds (tests). */
  now?: () => number;
}

/**
 * A request as it is added to the store: an entry without its id (the store gives it one).
 *
 * @example
 * ```ts
 * import { createDevtoolsStore, type DevtoolsEntryInit } from '@exponentialcms/devtools';
 *
 * const init: DevtoolsEntryInit = {
 *   startedAt: Date.now(), state: 'pending', method: 'POST', endpoint: 'https://www.example.com/api/graphql',
 *   operationName: 'Page', documentHash: undefined, persistedId: undefined, status: undefined, durationMs: undefined,
 *   retries: 0, cacheTags: [], schemaHash: undefined, requestId: undefined, cacheState: undefined,
 *   rateLimit: { limit: undefined, remaining: undefined, resetSeconds: undefined },
 *   errorKind: undefined, errorCodes: [], errorMessage: undefined,
 * };
 * const store = createDevtoolsStore();
 * const id = store.add(init);
 * store.update(id, { state: 'done', status: 200, durationMs: 42 });
 * ```
 */
export type DevtoolsEntryInit = Omit<DevtoolsEntry, 'id'>;

/**
 * The bounded store of requests and events that the middleware writes to and the overlay reads from. Made by
 * {@link createDevtoolsStore}, or by `devtoolsMiddleware()` (as `devtools.store`).
 *
 * @example
 * ```ts
 * const entry = devtools.store.findByRequestId('a1b2c3');
 * if (entry) console.log(entry.operationName, entry.cacheTags);
 * devtools.store.clear();
 * ```
 */
export interface DevtoolsStore {
  readonly limit: number;
  /** Adds a request and returns its id. */
  add(entry: DevtoolsEntryInit): number;
  /** Changes a request still in the buffer; false when it was pushed out. */
  update(id: number, patch: Partial<DevtoolsEntryInit>): boolean;
  /** The request with this id, while it is in the buffer. */
  get(id: number): Readonly<DevtoolsEntry> | undefined;
  /** The most recent request with this X-Request-Id. */
  findByRequestId(requestId: string): Readonly<DevtoolsEntry> | undefined;
  /** Adds an event (a warning, a note). */
  addEvent(event: Omit<DevtoolsEvent, 'time'> & { time?: number }): void;
  /** Notes the schema hash of an answer; a change from the one before adds a schema-changed warning. */
  noteSchemaHash(hash: string | undefined): void;
  /** Calls the listener after every change; returns the function that stops it. */
  subscribe(listener: DevtoolsListener): () => void;
  snapshot(): DevtoolsSnapshot;
  /** Forgets every request and event (the schema hash too). */
  clear(): void;
}

function positive(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isInteger(value) && value > 0 ? value : fallback;
}

function copyEntry(entry: DevtoolsEntry): DevtoolsEntry {
  return { ...entry, cacheTags: [...entry.cacheTags], errorCodes: [...entry.errorCodes], rateLimit: { ...entry.rateLimit } };
}

/**
 * Creates the store the middleware writes to and the overlay reads from. One store can be shared by the
 * middleware of several clients.
 *
 * @example
 * ```ts
 * import { createDevtoolsStore, devtoolsMiddleware } from '@exponentialcms/devtools';
 *
 * const store = createDevtoolsStore({ limit: 100 });
 * const middleware = devtoolsMiddleware({ store });
 * const stop = store.subscribe((s) => console.log(s.entries.length));
 * ```
 */
export function createDevtoolsStore(options: DevtoolsStoreOptions = {}): DevtoolsStore {
  const limit = positive(options.limit, 200);
  const eventLimit = positive(options.eventLimit, 50);
  const now = options.now ?? Date.now;
  let entries: DevtoolsEntry[] = [];
  let events: DevtoolsEvent[] = [];
  let schemaHash: string | undefined;
  let dropped = 0;
  let nextId = 1;
  const listeners = new Set<DevtoolsListener>();

  const snapshot = (): DevtoolsSnapshot => ({
    entries: entries.map(copyEntry),
    events: events.map((e) => ({ ...e })),
    schemaHash,
    dropped,
    limit,
  });
  const notify = (): void => {
    if (listeners.size === 0) {
      return;
    }
    const current = snapshot();
    for (const listener of [...listeners]) {
      try {
        listener(current);
      } catch {
        // a broken listener must never break the requests of the app
      }
    }
  };
  const pushEvent = (event: Omit<DevtoolsEvent, 'time'> & { time?: number }): void => {
    events.push({ ...event, time: event.time ?? now() });
    if (events.length > eventLimit) {
      events = events.slice(events.length - eventLimit);
    }
  };

  return {
    limit,
    add(init) {
      const entry: DevtoolsEntry = { ...init, id: nextId++, cacheTags: [...init.cacheTags], errorCodes: [...init.errorCodes], rateLimit: { ...init.rateLimit } };
      entries.push(entry);
      if (entries.length > limit) {
        dropped += entries.length - limit;
        entries = entries.slice(entries.length - limit);
      }
      notify();
      return entry.id;
    },
    update(id, patch) {
      const entry = entries.find((e) => e.id === id);
      if (!entry) {
        return false;
      }
      Object.assign(entry, patch);
      notify();
      return true;
    },
    get(id) {
      const entry = entries.find((e) => e.id === id);
      return entry ? copyEntry(entry) : undefined;
    },
    findByRequestId(requestId) {
      for (let i = entries.length - 1; i >= 0; i--) {
        const entry = entries[i];
        if (entry && entry.requestId === requestId) {
          return copyEntry(entry);
        }
      }
      return undefined;
    },
    addEvent(event) {
      pushEvent(event);
      notify();
    },
    noteSchemaHash(hash) {
      if (!hash || hash === schemaHash) {
        return;
      }
      if (schemaHash !== undefined) {
        pushEvent({
          level: 'warning',
          type: 'schema-changed',
          message: `The schema changed from ${schemaHash} to ${hash}: regenerate types and persisted queries, reload the app`,
          previous: schemaHash,
          current: hash,
        });
      }
      schemaHash = hash;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot,
    clear() {
      entries = [];
      events = [];
      schemaHash = undefined;
      dropped = 0;
      notify();
    },
  };
}

/**
 * What one component asked for: its requests, the cache tags, schema hashes and request ids of their answers.
 *
 * @example
 * ```ts
 * import { groupByComponent, type DevtoolsComponentSummary } from '@exponentialcms/devtools';
 *
 * const failing: DevtoolsComponentSummary[] = groupByComponent(devtools.store).filter((c) => c.errors > 0);
 * for (const c of failing) console.warn(c.component ?? '(no component)', c.lastError, c.lastRequestId);
 * ```
 */
export interface DevtoolsComponentSummary {
  /** The component (`meta.component`); undefined collects the requests that named none. */
  component: string | undefined;
  /** The ids of its entries, oldest first. */
  entryIds: number[];
  count: number;
  pending: number;
  errors: number;
  retries: number;
  /** Every cache tag of its answers, each once, in the order first seen. */
  cacheTags: string[];
  /** Every schema hash of its answers, in the order seen (more than one: the schema changed under it). */
  schemaHashes: string[];
  /** The X-Request-Id of its newest answer that had one: the id to look for in the server log. */
  lastRequestId: string | undefined;
  /** The labels (`meta.label`) of its requests, each once. */
  labels: string[];
  /** The GraphQL error codes (or the error kind, without a code) and how often. */
  errorCodes: { code: string; count: number }[];
  /** The message of its newest error. */
  lastError: string | undefined;
  averageMs: number | undefined;
  /** When its newest request started (epoch milliseconds). */
  lastAt: number;
}

/**
 * Groups the requests of a snapshot (or of the store) by the component that asked (`meta.component`): per
 * component its requests, the union of their cache tags, the schema hashes, the last request id and the errors.
 * The component seen most recently comes first; requests without a component come last, as `component:
 * undefined`.
 *
 * @example
 * ```ts
 * import { createClient } from '@exponentialcms/client';
 * import { devtoolsMiddleware, groupByComponent } from '@exponentialcms/devtools';
 *
 * const devtools = devtoolsMiddleware();
 * const client = createClient({ url: 'https://www.example.com', middleware: [devtools] });
 * await client.execute('{ node(urlAlias: "") { name } }', {}, { meta: { component: 'ArticleList' } });
 * const [list] = groupByComponent(devtools.store);
 * console.log(list?.component, list?.cacheTags, list?.lastRequestId); // 'ArticleList', ['ez-all', ...], 'a1b2c3'
 * ```
 */
export function groupByComponent(source: DevtoolsSnapshot | Pick<DevtoolsStore, 'snapshot'>): DevtoolsComponentSummary[] {
  const snap = 'snapshot' in source ? source.snapshot() : source;
  const groups = new Map<string | undefined, { summary: DevtoolsComponentSummary; tags: Set<string>; codes: Map<string, number>; total: number; timed: number; last: number }>();
  for (const entry of snap.entries) {
    const key = entry.component;
    let group = groups.get(key);
    if (!group) {
      group = {
        summary: {
          component: key,
          entryIds: [],
          count: 0,
          pending: 0,
          errors: 0,
          retries: 0,
          cacheTags: [],
          schemaHashes: [],
          lastRequestId: undefined,
          labels: [],
          errorCodes: [],
          lastError: undefined,
          averageMs: undefined,
          lastAt: entry.startedAt,
        },
        tags: new Set<string>(),
        codes: new Map<string, number>(),
        total: 0,
        timed: 0,
        last: entry.id,
      };
      groups.set(key, group);
    }
    const summary = group.summary;
    summary.entryIds.push(entry.id);
    summary.count++;
    summary.retries += entry.retries;
    summary.lastAt = Math.max(summary.lastAt, entry.startedAt);
    group.last = Math.max(group.last, entry.id);
    if (entry.state === 'pending') {
      summary.pending++;
    } else if (entry.durationMs !== undefined) {
      group.total += entry.durationMs;
      group.timed++;
    }
    if (entry.state === 'error') {
      summary.errors++;
      summary.lastError = entry.errorMessage ?? entry.errorKind ?? summary.lastError;
      for (const code of entry.errorCodes.length > 0 ? entry.errorCodes : [entry.errorKind ?? 'error']) {
        group.codes.set(code, (group.codes.get(code) ?? 0) + 1);
      }
    }
    for (const tag of entry.cacheTags) {
      if (!group.tags.has(tag)) {
        group.tags.add(tag);
        summary.cacheTags.push(tag);
      }
    }
    if (entry.schemaHash && !summary.schemaHashes.includes(entry.schemaHash)) {
      summary.schemaHashes.push(entry.schemaHash);
    }
    if (entry.requestId) {
      summary.lastRequestId = entry.requestId;
    }
    if (entry.label && !summary.labels.includes(entry.label)) {
      summary.labels.push(entry.label);
    }
  }
  return [...groups.values()]
    .sort((a, b) => (a.summary.component === undefined ? 1 : 0) - (b.summary.component === undefined ? 1 : 0) || b.last - a.last)
    .map((group) => ({
      ...group.summary,
      errorCodes: ranked(group.codes, Number.MAX_SAFE_INTEGER).map(({ key, count }) => ({ code: key, count })),
      averageMs: group.timed > 0 ? Math.round(group.total / group.timed) : undefined,
    }));
}

/**
 * The summary of a snapshot: what is slow, what is asked for most, what fails.
 *
 * @example
 * ```ts
 * import { summarize, type DevtoolsSummary } from '@exponentialcms/devtools';
 *
 * const summary: DevtoolsSummary = summarize(devtools.store);
 * console.log(`${summary.count} requests, ${summary.errors} failed, ${summary.averageMs ?? '-'} ms on average`);
 * ```
 */
export interface DevtoolsSummary {
  count: number;
  pending: number;
  errors: number;
  retries: number;
  /** The slowest finished requests, slowest first. */
  slowest: Readonly<DevtoolsEntry>[];
  /** The cache tags seen most, by the number of requests that carried them. */
  tags: { tag: string; count: number }[];
  /** The GraphQL error codes (or the error kind, without a code) and how often. */
  errorCodes: { code: string; count: number }[];
  /** Per operation (or document hash): requests and average milliseconds. */
  operations: { name: string; count: number; averageMs: number | undefined }[];
  /** How often each cache state came back (HIT, MISS, BYPASS). */
  cacheStates: Record<string, number>;
  /** Every schema hash seen, in order. */
  schemaHashes: string[];
  averageMs: number | undefined;
  /** Per component (`meta.component` of the requests): see groupByComponent(). */
  components: DevtoolsComponentSummary[];
}

function ranked(counts: Map<string, number>, top: number): { key: string; count: number }[] {
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
    .slice(0, top)
    .map(([key, count]) => ({ key, count }));
}

/**
 * Sums up a snapshot (or the store itself): the slowest requests, the most frequent tags, the errors.
 *
 * @example
 * ```ts
 * import { summarize } from '@exponentialcms/devtools';
 *
 * const { slowest, tags, errorCodes } = summarize(devtools.store, { top: 3 });
 * console.table(slowest.map((e) => ({ operation: e.operationName, ms: e.durationMs })));
 * console.log(tags, errorCodes);
 * ```
 */
export function summarize(source: DevtoolsSnapshot | Pick<DevtoolsStore, 'snapshot'>, options: { top?: number } = {}): DevtoolsSummary {
  const snap = 'snapshot' in source ? source.snapshot() : source;
  const top = positive(options.top, 5);
  const entries = snap.entries;
  const tagCounts = new Map<string, number>();
  const codeCounts = new Map<string, number>();
  const operations = new Map<string, { count: number; total: number; timed: number }>();
  const cacheStates: Record<string, number> = {};
  const schemaHashes: string[] = [];
  let total = 0;
  let timed = 0;
  for (const entry of entries) {
    for (const tag of new Set(entry.cacheTags)) {
      tagCounts.set(tag, (tagCounts.get(tag) ?? 0) + 1);
    }
    if (entry.state === 'error') {
      const codes = entry.errorCodes.length > 0 ? entry.errorCodes : [entry.errorKind ?? 'error'];
      for (const code of codes) {
        codeCounts.set(code, (codeCounts.get(code) ?? 0) + 1);
      }
    }
    const name = entry.operationName ?? entry.persistedId ?? entry.documentHash ?? '(anonymous)';
    const op = operations.get(name) ?? { count: 0, total: 0, timed: 0 };
    op.count++;
    if (entry.durationMs !== undefined && entry.state !== 'pending') {
      op.total += entry.durationMs;
      op.timed++;
      total += entry.durationMs;
      timed++;
    }
    operations.set(name, op);
    if (entry.cacheState) {
      Object.defineProperty(cacheStates, entry.cacheState, { value: (Object.hasOwn(cacheStates, entry.cacheState) ? cacheStates[entry.cacheState] ?? 0 : 0) + 1, enumerable: true, writable: true, configurable: true });
    }
    if (entry.schemaHash && !schemaHashes.includes(entry.schemaHash)) {
      schemaHashes.push(entry.schemaHash);
    }
  }
  const slowest = entries
    .filter((e) => e.state !== 'pending' && e.durationMs !== undefined)
    .sort((a, b) => (b.durationMs ?? 0) - (a.durationMs ?? 0) || a.id - b.id)
    .slice(0, top);
  return {
    count: entries.length,
    pending: entries.filter((e) => e.state === 'pending').length,
    errors: entries.filter((e) => e.state === 'error').length,
    retries: entries.reduce((sum, e) => sum + e.retries, 0),
    slowest,
    tags: ranked(tagCounts, top).map(({ key, count }) => ({ tag: key, count })),
    errorCodes: ranked(codeCounts, top).map(({ key, count }) => ({ code: key, count })),
    operations: [...operations.entries()]
      .sort((a, b) => b[1].count - a[1].count || (a[0] < b[0] ? -1 : 1))
      .map(([name, op]) => ({ name, count: op.count, averageMs: op.timed > 0 ? Math.round(op.total / op.timed) : undefined })),
    cacheStates,
    schemaHashes,
    averageMs: timed > 0 ? Math.round(total / timed) : undefined,
    components: groupByComponent(snap),
  };
}

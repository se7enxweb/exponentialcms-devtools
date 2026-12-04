/**
 * The devtools store: a bounded ring buffer of the requests a client sent, the warnings seen on the way (a schema
 * that changed under a running app), and a summary of both. No dependency, no DOM: it works in Node, edge runtimes
 * and browsers alike.
 */

/** The rate-limit headers of an answer (X-RateLimit-Limit, -Remaining, -Reset). */
export interface DevtoolsRateLimit {
  limit: number | undefined;
  remaining: number | undefined;
  resetSeconds: number | undefined;
}

/** One request as the devtools recorded it. */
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
}

/** Something worth a look that is not a single request. */
export interface DevtoolsEvent {
  time: number;
  level: 'info' | 'warning';
  type: 'schema-changed' | 'cleared' | string;
  message: string;
  previous?: string;
  current?: string;
}

/** A copy of the store's state at one moment. */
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

export type DevtoolsListener = (snapshot: DevtoolsSnapshot) => void;

export interface DevtoolsStoreOptions {
  /** How many requests to keep (default 200; the oldest go first). */
  limit?: number;
  /** How many events to keep (default 50). */
  eventLimit?: number;
  /** Now in milliseconds (tests). */
  now?: () => number;
}

export type DevtoolsEntryInit = Omit<DevtoolsEntry, 'id'>;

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
 * Creates the store the middleware writes to and the overlay reads from.
 *
 *   const store = createDevtoolsStore({ limit: 100 });
 *   const stop = store.subscribe((s) => console.log(s.entries.length));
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

/** The summary of a snapshot: what is slow, what is asked for most, what fails. */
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
 *   const { slowest, tags, errorCodes } = summarize(store, { top: 3 });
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
  };
}

/**
 * The client middleware of the devtools: it records every request of an `@exponentialcms/client` into a store,
 * without reading answers twice and without ever recording the Authorization header.
 */

import type { ExponentialError, Middleware, RequestContext, ResponseContext } from '@exponentialcms/client';
import { createDevtoolsStore, type DevtoolsStore } from './store.js';

/** The words of a variable name that mark a secret: its value is recorded as "[redacted]". */
export const REDACTED_WORDS: readonly string[] = ['token', 'password', 'passwd', 'secret', 'key', 'authorization', 'cookie', 'credential', 'credentials'];

export const REDACTED = '[redacted]';

export interface DevtoolsMiddlewareOptions {
  /** The store to write to (default: a new one; read it as `middleware.store`). */
  store?: DevtoolsStore;
  /** Record the variables of each request, secrets redacted (default false: only the document hash). */
  captureVariables?: boolean;
  /** More words that mark a secret variable name (added to REDACTED_WORDS). */
  redactWords?: string[];
  /** Now in milliseconds (tests). */
  now?: () => number;
}

/** The middleware, with the store it writes to and a way to add what only the caller sees. */
export interface DevtoolsMiddleware extends Middleware {
  readonly store: DevtoolsStore;
  /**
   * Adds the error codes of a partial answer (`allowPartial: true` returns errors instead of throwing, so the
   * middleware does not see them): `devtools.noteResult(await client.execute(doc, vars, { allowPartial: true }))`.
   */
  noteResult(result: { requestId: string | undefined; errors: { extensions?: { code?: string } }[] | undefined }): void;
}

function words(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((w) => w !== '');
}

/**
 * Whether a variable name marks a secret: one of its words, or its end, is a secret word (apiKey, access_token, apikey).
 *
 *   isSecretName('accessToken')   // true
 *   isSecretName('keywords')      // false
 */
export function isSecretName(name: string, extra: readonly string[] = []): boolean {
  const list = [...REDACTED_WORDS, ...extra.map((w) => w.toLowerCase())];
  const lower = name.toLowerCase();
  return words(name).some((w) => list.includes(w)) || list.some((w) => lower.endsWith(w));
}

/**
 * A copy of variables with secret values replaced by "[redacted]": by name (token, password, secret, key ...), at
 * any depth, and any string that looks like an Exponential API key (expk_...) whatever its name.
 *
 *   redactVariables({ id: 5, input: { password: 'x' } })   // { id: 5, input: { password: '[redacted]' } }
 */
export function redactVariables(value: unknown, extra: readonly string[] = [], depth = 0): unknown {
  if (depth > 20) {
    return REDACTED;
  }
  if (typeof value === 'string') {
    return /^expk_/.test(value) || /^Bearer\s/i.test(value) ? REDACTED : value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactVariables(item, extra, depth + 1));
  }
  if (typeof value === 'object' && value !== null) {
    if (typeof Blob !== 'undefined' && value instanceof Blob) {
      return '[file]';
    }
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = isSecretName(key, extra) ? REDACTED : redactVariables(item, extra, depth + 1);
    }
    return out;
  }
  return value;
}

function fnv1a(text: string, seed: number): string {
  let hash = seed >>> 0;
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/**
 * The first 16 hex digits of the SHA-256 of a document (Web Crypto); where there is none (an old browser over
 * plain http), two FNV-1a hashes, which are not cryptographic but tell documents apart as well.
 *
 *   await documentHash('{ node(id: 2) { name } }')   // '5f0c...'
 */
export async function documentHash(text: string): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (subtle) {
    const digest = await subtle.digest('SHA-256', new TextEncoder().encode(text));
    return [...new Uint8Array(digest)].slice(0, 8).map((b) => b.toString(16).padStart(2, '0')).join('');
  }
  return fnv1a(text, 0x811c9dc5) + fnv1a(text, 0x01000193);
}

interface Payload {
  query: string | undefined;
  id: string | undefined;
  variables: unknown;
  /** Text that identifies the request among retries (body, or the address of a GET). */
  key: string;
}

function parseJson(text: string | null | undefined): unknown {
  if (!text) {
    return undefined;
  }
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function field(record: unknown, name: string): unknown {
  return typeof record === 'object' && record !== null && !Array.isArray(record) ? (record as Record<string, unknown>)[name] : undefined;
}

function readPayload(context: RequestContext): Payload {
  let body: unknown;
  let key = `${context.method} ${context.url}`;
  if (context.method === 'GET') {
    const query = context.url.indexOf('?');
    const params = new URLSearchParams(query >= 0 ? context.url.slice(query + 1) : '');
    body = { query: params.get('query') ?? undefined, id: params.get('id') ?? undefined, variables: parseJson(params.get('variables')) };
  } else if (typeof context.body === 'string') {
    body = parseJson(context.body);
    key += ` ${context.body}`;
  } else if (context.body !== undefined && typeof context.body.get === 'function') {
    // multipart (files): the GraphQL request is the "operations" part
    const operations = context.body.get('operations');
    body = typeof operations === 'string' ? parseJson(operations) : undefined;
    key += ` ${typeof operations === 'string' ? operations : ''}`;
  }
  const query = field(body, 'query');
  const id = field(body, 'id');
  return { query: typeof query === 'string' ? query : undefined, id: typeof id === 'string' ? id : undefined, variables: field(body, 'variables'), key };
}

/**
 * The name of the first operation of a document, when it has one (comments, strings and fragments skipped).
 *
 *   operationNameOf('query Page($id: Int) { node(id: $id) { name } }')   // 'Page'
 */
export function operationNameOf(query: string): string | undefined {
  const text = query.replace(/"""[\s\S]*?"""|"(?:\\.|[^"\\\n])*"/g, '""').replace(/#[^\n\r]*/g, ' ');
  // the words outside braces and parentheses are the definitions' heads
  let depth = 0;
  let top = '';
  for (const char of text) {
    if (char === '{' || char === '(') {
      top += depth === 0 ? ` ${char} ` : '';
      depth++;
    } else if (char === '}' || char === ')') {
      depth = Math.max(0, depth - 1);
      top += ' ';
    } else if (depth === 0) {
      top += char;
    }
  }
  const match = /(?:^|\s)(query|mutation|subscription)\b\s*([_A-Za-z][_0-9A-Za-z]*)?/.exec(top);
  return match?.[2];
}

function endpointOf(url: string): string {
  const query = url.indexOf('?');
  return query >= 0 ? url.slice(0, query) : url;
}

function numberHeader(headers: Headers, name: string): number | undefined {
  const value = headers.get(name);
  return value !== null && /^\d+$/.test(value.trim()) ? Number(value) : undefined;
}

function tagsOf(headers: Headers): string[] {
  const value = headers.get('X-Exponential-Cache-Tags');
  return value ? value.split(/[\s,]+/).filter((t) => t !== '') : [];
}

/**
 * The client middleware that records each request: operation, document hash, status, duration, retries, cache
 * tags, schema hash (a warning when it changes), X-Request-Id, cache state, rate limit and GraphQL error codes.
 * Variables only with `captureVariables: true`, secrets redacted. The Authorization header is never recorded.
 *
 *   const devtools = devtoolsMiddleware();
 *   const client = createClient({ url, middleware: [devtools] });
 *   devtools.store.subscribe((s) => console.table(s.entries));
 */
export function devtoolsMiddleware(options: DevtoolsMiddlewareOptions = {}): DevtoolsMiddleware {
  const now = options.now ?? Date.now;
  const store = options.store ?? createDevtoolsStore({ now });
  const extra = options.redactWords ?? [];
  // the entry and the start of each attempt (a context is one attempt)
  const attempts = new WeakMap<RequestContext, { id: number; started: number }>();
  // the last entry of a request text, so a retry updates it instead of adding another (bounded)
  const lastByKey = new Map<string, { id: number; attempt: number }>();

  const remember = (key: string, id: number, attempt: number): void => {
    lastByKey.delete(key);
    lastByKey.set(key, { id, attempt });
    if (lastByKey.size > store.limit) {
      const oldest = lastByKey.keys().next();
      if (!oldest.done) {
        lastByKey.delete(oldest.value);
      }
    }
  };

  return {
    store,
    async onRequest(context) {
      const started = now();
      const payload = readPayload(context);
      const previous = lastByKey.get(payload.key);
      const prior = previous ? store.get(previous.id) : undefined;
      // a retry: a later attempt of the same text, or the same attempt again after a 401 with fresh credentials
      if (
        previous &&
        prior &&
        prior.state !== 'pending' &&
        (context.attempt > previous.attempt || (context.attempt === previous.attempt && context.attempt > 0 && prior.status === 401))
      ) {
        store.update(previous.id, { state: 'pending', retries: prior.retries + 1, status: undefined, durationMs: undefined });
        attempts.set(context, { id: previous.id, started });
        remember(payload.key, previous.id, context.attempt);
        return;
      }
      const id = store.add({
        startedAt: started,
        state: 'pending',
        method: context.method,
        endpoint: endpointOf(context.url),
        operationName: context.operationName ?? (payload.query !== undefined ? operationNameOf(payload.query) : undefined),
        documentHash: payload.query !== undefined ? await documentHash(payload.query) : undefined,
        persistedId: payload.id,
        ...(options.captureVariables && payload.variables !== undefined ? { variables: redactVariables(payload.variables, extra) } : {}),
        status: undefined,
        durationMs: undefined,
        retries: 0,
        cacheTags: [],
        schemaHash: undefined,
        requestId: undefined,
        cacheState: undefined,
        rateLimit: { limit: undefined, remaining: undefined, resetSeconds: undefined },
        errorKind: undefined,
        errorCodes: [],
        errorMessage: undefined,
      });
      attempts.set(context, { id, started });
      remember(payload.key, id, context.attempt);
    },
    onResponse(context: ResponseContext) {
      const attempt = attempts.get(context.request);
      if (!attempt) {
        return;
      }
      const headers = context.headers;
      const schemaHash = headers.get('X-GraphQL-Schema') ?? undefined;
      store.update(attempt.id, {
        state: context.status >= 400 ? 'error' : 'done',
        status: context.status,
        durationMs: context.durationMs,
        cacheTags: tagsOf(headers),
        schemaHash,
        requestId: headers.get('X-Request-Id') ?? undefined,
        cacheState: headers.get('X-GraphQL-Cache')?.toUpperCase() ?? undefined,
        rateLimit: {
          limit: numberHeader(headers, 'X-RateLimit-Limit'),
          remaining: numberHeader(headers, 'X-RateLimit-Remaining'),
          resetSeconds: numberHeader(headers, 'X-RateLimit-Reset'),
        },
        errorKind: undefined,
        errorCodes: [],
        errorMessage: undefined,
      });
      store.noteSchemaHash(schemaHash);
    },
    onError(error: ExponentialError, context: RequestContext) {
      const attempt = attempts.get(context);
      if (!attempt) {
        return;
      }
      const entry = store.get(attempt.id);
      const list = (error as { errors?: unknown }).errors;
      const codes = error.kind === 'graphql' && Array.isArray(list)
        ? list.map((e) => {
            const code = field(field(e, 'extensions'), 'code');
            return typeof code === 'string' ? code : 'UNKNOWN';
          })
        : [];
      store.update(attempt.id, {
        state: 'error',
        status: entry?.status ?? error.status,
        durationMs: entry?.durationMs ?? now() - attempt.started,
        requestId: entry?.requestId ?? error.requestId,
        errorKind: error.kind,
        errorCodes: codes,
        errorMessage: error.message,
      });
    },
    noteResult(result) {
      if (!result.requestId || !result.errors || result.errors.length === 0) {
        return;
      }
      const entry = store.findByRequestId(result.requestId);
      if (entry) {
        store.update(entry.id, {
          state: 'error',
          errorKind: 'graphql',
          errorCodes: result.errors.map((e) => e.extensions?.code ?? 'UNKNOWN'),
        });
      }
    },
  };
}

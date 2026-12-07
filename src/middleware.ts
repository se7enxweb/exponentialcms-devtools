/**
 * The client middleware of the devtools: it records every request of an `@exponentialcms/client` into a store,
 * without reading answers twice and without ever recording the Authorization header.
 */

import type { ExponentialError, Middleware, RequestContext, ResponseContext } from '@exponentialcms/client';
import { createDevtoolsStore, type DevtoolsStore } from './store.js';

/**
 * The words that mark a secret variable name, anywhere in it and in any case (refreshToken, X-Api-Key, sessionid):
 * its value is recorded as "[redacted]". Names such as "keywords" or "shipping" are redacted too; when in doubt the
 * devtools hide a value rather than show a secret.
 *
 * @example
 * ```ts
 * import { REDACTED_WORDS, devtoolsMiddleware } from '@exponentialcms/devtools';
 *
 * console.log(REDACTED_WORDS.includes('token')); // true
 * const devtools = devtoolsMiddleware({ captureVariables: true, redactWords: ['iban', 'birthdate'] });
 * ```
 */
export const REDACTED_WORDS: readonly string[] = [
  'token',
  'password',
  'passwd',
  'pass',
  'pwd',
  'secret',
  'key',
  'auth',
  'authorization',
  'cookie',
  'credential',
  'session',
  'sessionid',
  'sid',
  'jwt',
  'otp',
  'pin',
  'signature',
  'refresh',
];

/**
 * The text that stands in for a secret value in recorded variables and labels.
 *
 * @example
 * ```ts
 * import { REDACTED, redactVariables } from '@exponentialcms/devtools';
 *
 * const copy = redactVariables({ password: 'hunter2' }) as { password: string };
 * console.log(copy.password === REDACTED); // true
 * ```
 */
export const REDACTED = '[redacted]';

/**
 * Options of {@link devtoolsMiddleware}.
 *
 * @example
 * ```ts
 * import { createDevtoolsStore, devtoolsMiddleware, type DevtoolsMiddlewareOptions } from '@exponentialcms/devtools';
 *
 * const options: DevtoolsMiddlewareOptions = { store: createDevtoolsStore({ limit: 50 }), captureVariables: true };
 * const devtools = devtoolsMiddleware(options);
 * ```
 */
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

/**
 * The middleware, with the store it writes to and a way to add what only the caller sees.
 *
 * @example
 * ```ts
 * import { createClient } from '@exponentialcms/client';
 * import { devtoolsMiddleware, type DevtoolsMiddleware } from '@exponentialcms/devtools';
 *
 * const devtools: DevtoolsMiddleware = devtoolsMiddleware();
 * const client = createClient({ url: 'https://www.example.com', middleware: [devtools] });
 * devtools.noteResult(await client.execute('{ node(urlAlias: "") { name } }', {}, { allowPartial: true }));
 * ```
 */
export interface DevtoolsMiddleware extends Middleware {
  readonly store: DevtoolsStore;
  /**
   * Adds the error codes of a partial answer (`allowPartial: true` returns errors instead of throwing, so the
   * middleware does not see them): `devtools.noteResult(await client.execute(doc, vars, { allowPartial: true }))`.
   */
  noteResult(result: { requestId: string | undefined; errors: { extensions?: { code?: string } }[] | undefined }): void;
}

/**
 * Whether a variable name marks a secret: it contains a secret word, in any case (apiKey, access_token,
 * refreshToken, SessionID, otp).
 *
 * @example
 * ```ts
 * import { isSecretName } from '@exponentialcms/devtools';
 *
 * isSecretName('refreshToken'); // true
 * isSecretName('limit'); // false
 * isSecretName('iban', ['iban']); // true
 * ```
 */
export function isSecretName(name: string, extra: readonly string[] = []): boolean {
  const lower = name.toLowerCase();
  return [...REDACTED_WORDS, ...extra.map((w) => w.toLowerCase())].some((w) => w !== '' && lower.includes(w));
}

/**
 * Whether a value looks like a credential whatever its name: an API key, a bearer header, a JWT.
 *
 * @example
 * ```ts
 * import { isSecretValue } from '@exponentialcms/devtools';
 *
 * isSecretValue('Bearer abc.def.ghi'); // true
 * isSecretValue('news'); // false
 * ```
 */
export function isSecretValue(value: string): boolean {
  return /^expk_/i.test(value) || /^Bearer\s/i.test(value) || /^eyJ[\w-]+\.[\w-]+\./.test(value);
}

/**
 * A copy of variables with secret values replaced by "[redacted]": by name (token, password, secret, key, session
 * ...), at any depth, and any string that looks like an API key (expk_...), a bearer header or a JWT whatever its
 * name. The copy is built with own properties only, so a key such as "__proto__" never changes a prototype.
 *
 * @example
 * ```ts
 * import { redactVariables } from '@exponentialcms/devtools';
 *
 * redactVariables({ id: 5, input: { password: 'x' } }); // { id: 5, input: { password: '[redacted]' } }
 * ```
 */
export function redactVariables(value: unknown, extra: readonly string[] = [], depth = 0): unknown {
  if (depth > 20) {
    return REDACTED;
  }
  if (typeof value === 'string') {
    return isSecretValue(value) ? REDACTED : value;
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
      // defineProperty: "__proto__" becomes an own property, never the prototype of the copy
      Object.defineProperty(out, key, {
        value: isSecretName(key, extra) ? REDACTED : redactVariables(item, extra, depth + 1),
        enumerable: true,
        writable: true,
        configurable: true,
      });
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
 * @example
 * ```ts
 * import { documentHash } from '@exponentialcms/devtools';
 *
 * const hash = await documentHash('{ node(id: 2) { name } }'); // 16 hex digits
 * ```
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
  /** Text that identifies the request among retries (body, or the address of a GET); only its hash is kept. */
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
 * @example
 * ```ts
 * import { operationNameOf } from '@exponentialcms/devtools';
 *
 * operationNameOf('query Page($id: Int) { node(id: $id) { name } }'); // 'Page'
 * operationNameOf('{ node(id: 2) { name } }'); // undefined
 * ```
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

/** The longest component name or label kept; longer ones are cut. */
const META_MAX = 120;

/**
 * `meta.component` and `meta.label` of a request (`RequestOptions.meta` of `@exponentialcms/client`), when they are
 * non-empty strings: cut to 120 characters, and "[redacted]" when one looks like a credential. The field is read
 * structurally, so a client without `meta` simply gives none.
 *
 * @example
 * ```ts
 * import { metaOf } from '@exponentialcms/devtools';
 *
 * metaOf({ meta: { component: 'ArticleList', label: 'news' } }); // { component: 'ArticleList', label: 'news' }
 * ```
 */
export function metaOf(context: object): { component?: string; label?: string } {
  const meta = (context as { meta?: unknown }).meta;
  const out: { component?: string; label?: string } = {};
  for (const name of ['component', 'label'] as const) {
    const value = field(meta, name);
    if (typeof value === 'string' && value.trim() !== '') {
      const text = value.trim();
      out[name] = isSecretValue(text) ? REDACTED : text.slice(0, META_MAX);
    }
  }
  return out;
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
 * `meta.component` and `meta.label` of a request (`client.execute(doc, vars, { meta: { component: 'Menu' } })`)
 * are kept with it, so the overlay and groupByComponent() can show what each component asked for.
 *
 * @example
 * ```ts
 * import { createClient } from '@exponentialcms/client';
 * import { devtoolsMiddleware } from '@exponentialcms/devtools';
 *
 * const devtools = devtoolsMiddleware();
 * const client = createClient({ url: 'https://www.example.com', middleware: [devtools] });
 * devtools.store.subscribe((s) => console.table(s.entries));
 * ```
 */
export function devtoolsMiddleware(options: DevtoolsMiddlewareOptions = {}): DevtoolsMiddleware {
  const now = options.now ?? Date.now;
  const store = options.store ?? createDevtoolsStore({ now });
  const extra = options.redactWords ?? [];
  // each attempt (the client makes a new context per attempt): its entry, start and the hash of its request text
  const attempts = new WeakMap<RequestContext, { id: number; started: number; key: string; attempt: number }>();
  // attempts that failed and may be retried, by the hash of their request text (never the text itself), newest last;
  // a later attempt takes one off, so each failed attempt is credited with at most one retry (bounded)
  const failed = new Map<string, { id: number; attempt: number; status: number | undefined }[]>();
  let failedCount = 0;

  const addFailed = (key: string, item: { id: number; attempt: number; status: number | undefined }): void => {
    const list = failed.get(key) ?? [];
    list.push(item);
    failed.set(key, list);
    failedCount++;
    while (failedCount > store.limit) {
      const oldest = failed.keys().next();
      if (oldest.done) {
        break;
      }
      const oldList = failed.get(oldest.value) ?? [];
      oldList.shift();
      failedCount--;
      if (oldList.length === 0) {
        failed.delete(oldest.value);
      }
    }
  };

  // the failed attempt a new attempt continues: the next attempt number, or the same one after a 401 (the client
  // signs in again and repeats the attempt); a first attempt after anything but a 401 is always a new request
  const takeFailed = (key: string, attempt: number): number | undefined => {
    const list = failed.get(key);
    if (!list) {
      return undefined;
    }
    for (let i = list.length - 1; i >= 0; i--) {
      const item = list[i];
      if (item && (attempt === item.attempt + 1 || (attempt === item.attempt && item.status === 401))) {
        list.splice(i, 1);
        failedCount--;
        if (list.length === 0) {
          failed.delete(key);
        }
        return item.id;
      }
    }
    return undefined;
  };

  return {
    store,
    async onRequest(context) {
      const started = now();
      const payload = readPayload(context);
      const key = await documentHash(payload.key);
      const previousId = takeFailed(key, context.attempt);
      const prior = previousId === undefined ? undefined : store.get(previousId);
      if (previousId !== undefined && prior && prior.state !== 'pending') {
        store.update(previousId, { state: 'pending', retries: prior.retries + 1, status: undefined, durationMs: undefined });
        attempts.set(context, { id: previousId, started, key, attempt: context.attempt });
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
        ...metaOf(context),
      });
      attempts.set(context, { id, started, key, attempt: context.attempt });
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
      // this attempt is over; a retry of it, if the client makes one, continues the same entry
      attempts.delete(context);
      addFailed(attempt.key, { id: attempt.id, attempt: attempt.attempt, status: entry?.status ?? error.status });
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

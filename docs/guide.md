# Guide: inspecting an Exponential app with @exponentialcms/devtools

This package answers the questions that come up while building a front end on Exponential: which queries does the
page send, how long do they take, which cache tags will purge it, was the answer cached, how close am I to the rate
limit, and did the schema change under me? It does that without a browser extension: a client middleware records,
an overlay shows, and a command line asks the site directly.

## Setup

Install it as a development dependency next to the client:

```sh
npm install --save-dev @exponentialcms/devtools
```

Add the middleware to the client in development builds:

```ts
import { createClient } from '@exponentialcms/client';
import { devtoolsMiddleware } from '@exponentialcms/devtools';

const dev = process.env.NODE_ENV !== 'production';
export const devtools = dev ? devtoolsMiddleware() : undefined;

export const client = createClient({
  url: 'https://www.example.com',
  siteaccess: 'site',
  middleware: devtools ? [devtools] : [],
});
```

Several clients (two siteaccesses, a server and a browser client in the same dev server) can share one store:

```ts
import { createClient } from '@exponentialcms/client';
import { createDevtoolsStore, devtoolsMiddleware } from '@exponentialcms/devtools';

const store = createDevtoolsStore({ limit: 500 });
const site = createClient({ url, siteaccess: 'site', middleware: [devtoolsMiddleware({ store })] });
const eng = createClient({ url, siteaccess: 'eng', middleware: [devtoolsMiddleware({ store })] });
```

## What is recorded

One entry per request (a retry updates its entry; it does not add another):

| Field | From |
|---|---|
| `operationName` | the `operationName` option, else the name in the document (`query Page { ... }`) |
| `documentHash` | the first 16 hex digits of the SHA-256 of the document text; the document itself is not kept |
| `persistedId` | the name or hash of a persisted query (`client.persisted('articles')`) |
| `method`, `endpoint` | GET or POST, and the end point without its query string |
| `state`, `status`, `durationMs` | pending, done or error; the HTTP status; the milliseconds of the last attempt |
| `retries` | attempts after the first: network errors, 502/503/504, 429 with a short Retry-After, a 401 with fresh credentials |
| `cacheTags` | `X-Exponential-Cache-Tags`: the purge tags of what the answer shows |
| `schemaHash` | `X-GraphQL-Schema` |
| `requestId` | `X-Request-Id`: quote it when asking the site's administrators |
| `cacheState` | `X-GraphQL-Cache`: HIT, MISS or BYPASS (persisted queries, the server's response cache) |
| `rateLimit` | `X-RateLimit-Limit`, `-Remaining`, `-Reset` |
| `errorKind`, `errorCodes`, `errorMessage` | the client's error kind, and the `extensions.code` of each GraphQL error |
| `variables` | only with `captureVariables: true`, secrets redacted |

The store keeps the newest `limit` entries (default 200) and counts those it dropped. When the schema hash of an
answer differs from the one before, it adds a `schema-changed` warning: generated types and persisted queries may no
longer match, and the app should be reloaded.

### Partial answers

With `allowPartial: true` the client returns errors instead of throwing, so the middleware does not see them. Hand
the result over:

```ts
const document = 'query Page($id: Int) { node(id: $id) { name } }';
const variables = { id: 2 };
const result = await client.execute(document, variables, { allowPartial: true });
devtools?.noteResult(result);
```

### Variables

Variables stay out of the store by default. Turn them on when you need them:

```ts
import { devtoolsMiddleware } from '@exponentialcms/devtools';

devtoolsMiddleware({ captureVariables: true, redactWords: ['iban', 'ssn'] });
```

A value is replaced by `[redacted]` when its name contains, in any case, a secret word: token, password, passwd,
pass, pwd, secret, key, auth, authorization, cookie, credential, session, sessionid, sid, jwt, otp, pin, signature,
refresh, and your `redactWords` (so `refreshToken`, `X-Api-Key` and `SessionID` are covered; `keywords` and
`shipping` are hidden too, on purpose). A value is also replaced when it looks like an API key (`expk_...`), a bearer
header (`Bearer ...`) or a JWT (`eyJ...`), whatever its name. Keys such as `__proto__` are copied as plain data and
never change a prototype. Files are recorded as `null` (as the client sends them in a multipart request) or
`[file]`. The request body itself is never kept: a retry is matched to its request by a hash of the body.

## Reading the store in code

```ts
import { summarize } from '@exponentialcms/devtools';

const stop = devtools.store.subscribe((snapshot) => {
  const last = snapshot.entries[snapshot.entries.length - 1];
  if (last?.state === 'error') console.warn(last.operationName, last.errorCodes, last.requestId);
});

const summary = summarize(devtools.store, { top: 5 });
console.table(summary.slowest.map((e) => ({ op: e.operationName, ms: e.durationMs })));
console.table(summary.tags);          // the most frequent cache tags
console.table(summary.errorCodes);    // FORBIDDEN, NOT_FOUND, or the error kind without a code
```

Snapshots are copies: changing one does not change the store. A listener that throws is ignored, so a broken
logger never breaks the app's requests. In a Node test or a server you can print `summarize()` after a render to see
what a page cost.

## The overlay

```ts
import { mountDevtoolsOverlay } from '@exponentialcms/devtools';

if (devtools) {
  mountDevtoolsOverlay({ store: devtools.store, enabled: process.env.NODE_ENV !== 'production' });
  // Vite: enabled: import.meta.env.DEV
}
```

Or define the element and place it yourself:

```ts
import { defineDevtoolsOverlay } from '@exponentialcms/devtools';

defineDevtoolsOverlay({ store: devtools.store, enabled: true, prefix: 'my-app', hotkey: 'Ctrl+Shift+D' });
document.body.append(document.createElement('my-app-devtools'));
```

- The button in the lower right corner shows the number of requests and errors. It, or the hotkey (default
  **Alt+Shift+E**), opens the panel; **Escape** or Close closes it.
- The panel lists the newest requests first (`rows`, default 50). Click a row (or Enter on it) for its detail: end
  point, document hash, request id, schema, rate limit, error message, cache tags and captured variables.
- Below: the events (schema changes), the most frequent tags and the error codes. Clear empties the store.
- The element renders into an open shadow root, so its CSS never reaches the page and the page's styles do not reach
  it; without shadow DOM every selector starts with the element's name. It follows the light or dark scheme.
- Defining the element again with the same store does nothing; with another store it throws (use another `prefix`
  for a second store).

### Development only

`enabled` is required and only the value `true` mounts anything. Use a build-time flag:

| Build tool | `enabled:` |
|---|---|
| Vite, Nuxt, SvelteKit, Astro | `import.meta.env.DEV` |
| webpack, Next.js, Rollup with replace | `process.env.NODE_ENV !== 'production'` |

A closed panel keeps no server data in the DOM, and every value is set with `textContent`, never `innerHTML`: a
node name of `<img src=x onerror=...>` shows as text.

### Server rendering

Importing the package touches no DOM: the element class is made when `defineDevtoolsOverlay()` runs. Call it in
client-only code (an effect, `onMount`, a client plugin). The middleware works on the server too, but each server
process has its own store; the overlay in the browser shows the browser's requests.

## The command line

```sh
exponential-devtools --help
```

### ping

```sh
$ exponential-devtools ping https://www.example.com --siteaccess eng
https://www.example.com/api/graphql: 200 in 84 ms
siteaccess  eng
languages   eng-GB, ger-DE
schema      19deb36636de
request id  6c1e9b89f56828ce
rate limit  119 of 120 left, reset in 60 s
signed in   no (anonymous)
```

### query

```sh
exponential-devtools query https://www.example.com --file page.graphql --variables '{"alias": "about"}'
exponential-devtools query https://www.example.com --query 'query ($id: Int) { node(id: $id) { name } }' --variables '{"id": 2}' --json
```

It prints the data, then the status and time, cache tags, cache state, rate limit, schema and request id, and every
GraphQL error with its code (exit code 1 when there are errors).

### tags

```sh
$ exponential-devtools tags https://www.example.com about-us
About us (node 61, /About-us)
ez-all
c61
ct12
l63
pl2
p2
p63
```

These are the tags a CDN or a framework cache stores the page under, and what a webhook's `tagsForEvent()` purges.
Use it to check that a page will be purged when its content changes.

### events

```sh
EXPONENTIAL_API_KEY=expk_... exponential-devtools events https://www.example.com
exponential-devtools events https://www.example.com --last-event-id 4.182211 --max-events 10 --json
exponential-devtools events https://www.example.com --query 'subscription { contentPublished(classes: ["ng_article"]) { objectId name } }'
```

It follows `/api/graphql/subscribe` with the client's `subscribe()`, which reconnects with Last-Event-ID when the
server ends a stream. On exit it prints the last id (`resume with --last-event-id ...`). Anonymous subscriptions are off
by default on the server (`AnonymousSubscriptions`): sign in with a key.

### verify-webhook

Capture a delivery (its raw body, and the `X-Exponential-Timestamp` and `X-Exponential-Signature` headers), then:

```sh
exponential-devtools verify-webhook --secret-file .webhook-secret \
  --timestamp 1764840000 --signature sha256=0f3c... --tolerance 86400 < delivery.json
```

`valid` (exit 0), or `invalid` with the reason (exit 1): `missing`, `stale_timestamp` (a capture older than
`--tolerance` seconds, default 300) or `bad_signature` (a wrong secret, or a body that was changed: saved as parsed
and re-serialized JSON, a newline added or removed by an editor).

### Keys and addresses

A key is read from `--key-file <file>` or `EXPONENTIAL_API_KEY`; `--key`, `--api-key`, `--token`, `--secret`,
`--password` and `--bearer` are refused, and so is any argument containing `expk_` (the message does not repeat it).
A key or secret file that its group or others can read gives a warning: `chmod 600` it (no check on Windows).
Addresses must be https, except exactly `localhost`, `127.0.0.0/8` and `[::1]`. A key is never printed.

Extra arguments are a usage error (exit 2): quote a value with spaces. Ctrl+C aborts the running request or the
event feed and exits with 130.

### In scripts and tests

`main(argv, env, io)` is the command line as a function:

```ts
import fs from 'node:fs';
import { main } from '@exponentialcms/devtools/cli';

let out = '';
const code = await main(['ping', 'https://www.example.com', '--json'], process.env, {
  stdout: (t) => { out += t; },
  stderr: (t) => process.stderr.write(t),
  readStdin: async () => new Uint8Array(),
  readFile: (path) => fs.promises.readFile(path, 'utf8'),
  // optional: stdinIsTTY, fileMode(path) for the permission warning, signal for Ctrl+C
});
```

## Revalidation with webhooks

The devtools help check the purge chain end to end: `tags` shows what a page is stored under, `events` shows the
journal events as they happen, and `verify-webhook` checks that your receiver's secret matches a real delivery. The
receiver itself is `createWebhookReceiver()` of `@exponentialcms/client` (or your framework adapter); see the client's
`docs/events-and-revalidation.md`.

## Troubleshooting

| Symptom | Cause |
|---|---|
| `shield-challenge` | the request shield wants a browser check: use a key (`--key-file`) or a path exempt from the check |
| `rate-limited` | `X-RateLimit-Remaining` reached 0; the overlay's detail shows when it resets |
| `INTROSPECTION_DISABLED` | the site does not answer schema questions anonymously: use a key with `graphql:read` |
| `events` stops at once with 401 or 403 | anonymous subscriptions are off: sign in with a key |
| a schema-changed warning | the site was updated: regenerate types (`exponential-codegen`), refresh persisted queries, reload |
| no entries in the overlay | the middleware is not on the client that sends the requests, or the overlay reads another store |
| `bad_signature` for a real delivery | the body file is not the exact bytes received, or the secret is another end point's |

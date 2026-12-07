# @exponentialcms/devtools

[![CI](https://github.com/se7enxweb/exponentialcms-devtools/actions/workflows/ci.yml/badge.svg)](https://github.com/se7enxweb/exponentialcms-devtools/actions/workflows/ci.yml) [![Live integration](https://github.com/se7enxweb/exponentialcms-devtools/actions/workflows/live.yml/badge.svg)](https://github.com/se7enxweb/exponentialcms-devtools/actions/workflows/live.yml) [![License: MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later](https://img.shields.io/badge/license-MIT%20OR%20LGPL--2.1--or--later%20OR%20GPL--2.0--or--later-blue)](LICENSING.md) ![npm: not published yet](https://img.shields.io/badge/npm-not%20published%20yet-lightgrey)

Developer tools for the [Exponential CMS](https://github.com/se7enxweb/exponential) TypeScript SDK, without a browser
extension: a client middleware that records each request (operation, document hash, status, duration, retries, cache
tags, schema hash, request id, cache state, rate limit, GraphQL error codes) into a bounded store, an `<exp-devtools>`
overlay that shows it over the page during development, and the `exponential-devtools` command line. TypeScript, ESM
and CommonJS, Node 20+, no runtime dependencies.

> Status: 1.0.0, not published yet. Peer: `@exponentialcms/client`.

> New here? The [5-minute Hello World](https://github.com/se7enxweb/create-exponentialcms/blob/main/docs/getting-started.md) runs Exponential 6 in a container and puts a typed query on a page.

```sh
npm install --save-dev @exponentialcms/client @exponentialcms/devtools
```

## Quick start: record requests

```ts
import { createClient } from '@exponentialcms/client';
import { devtoolsMiddleware, summarize } from '@exponentialcms/devtools';

const devtools = devtoolsMiddleware();
const client = createClient({ url: 'https://www.example.com', siteaccess: 'site', middleware: [devtools] });

await client.request('query Home { node(urlAlias: "") { name } }');

const [entry] = devtools.store.snapshot().entries;
console.log(entry.operationName, entry.status, entry.durationMs, entry.cacheTags, entry.cacheState, entry.requestId);
console.log(summarize(devtools.store).slowest);
```

## Quick start: the overlay (development only)

```ts
import { mountDevtoolsOverlay } from '@exponentialcms/devtools';

mountDevtoolsOverlay({ store: devtools.store, enabled: process.env.NODE_ENV !== 'production' });
// Vite: enabled: import.meta.env.DEV
```

A small "Exp" button appears in the lower right corner; it or **Alt+Shift+E** opens the panel with the request log,
the most frequent cache tags, the schema hash and the errors. **Escape** closes it. With `enabled: false` nothing is
defined and nothing is mounted. Framework apps call it once on the client side (in a Vue plugin, a React effect, a
SvelteKit `onMount` ...); the element is plain DOM and needs no framework.

## Per component: cache tags, schema hash and request id

Give a request the component that asked for it, and the devtools group by it. The label goes in `meta`, which only
middleware sees; it is never sent to the server.

```ts
await client.execute(ArticleList, { parentId: 2 }, { meta: { component: 'ArticleList' } });
// @exponentialcms/react: useQuery(ArticleList, { parentId: 2 }, { devtoolsLabel: 'ArticleList' })
// @exponentialcms/vue:   useExponentialQuery(ArticleList, { parentId: 2 }, { devtoolsLabel: 'ArticleList' })

for (const c of groupByComponent(devtools.store)) {
  console.log(c.component ?? '(none)', c.count, c.cacheTags, c.schemaHashes, c.lastRequestId, c.errorCodes);
}
```

The overlay's **Components** view shows the same per component: its requests (each a link to its detail in the log),
the union of their cache tags, the schema hash(es), the last request id and the errors. `summarize()` carries it as
`components`.

## Quick start: the command line

```sh
npx exponential-devtools ping https://www.example.com
npx exponential-devtools query https://www.example.com --query 'query ($a: String) { node(urlAlias: $a) { name } }' --variables '{"a": ""}'
npx exponential-devtools tags https://www.example.com about-us
EXPONENTIAL_API_KEY=expk_... npx exponential-devtools events https://www.example.com
npx exponential-devtools verify-webhook --secret-file .webhook-secret --timestamp 1764840000 --signature sha256=... < delivery.json
```

Every command takes `--json` for machine-readable output and `--siteaccess <name>`. A key comes only from
`--key-file <file>` or `EXPONENTIAL_API_KEY`, never from an argument.

## API

| Export | What it does |
|---|---|
| `devtoolsMiddleware({ store, captureVariables, redactWords, now })` | the client middleware; `.store` is its store, `.noteResult(result)` adds the error codes of a partial answer |
| `createDevtoolsStore({ limit, eventLimit, now })` | the ring buffer (default 200 requests, 50 events): `add`, `update`, `get`, `findByRequestId`, `addEvent`, `noteSchemaHash`, `subscribe`, `snapshot`, `clear` |
| `summarize(storeOrSnapshot, { top })` | counts, the slowest requests, the most frequent tags, error codes, operations with average times, cache states, schema hashes, `components` |
| `groupByComponent(storeOrSnapshot)` | per `meta.component`: requests, the union of cache tags, schema hashes, the last request id, labels, errors, average time |
| `metaOf(context)` | `meta.component` and `meta.label` of a request context, checked and cut to 120 characters |
| `defineDevtoolsOverlay({ store, enabled, prefix, hotkey, window, rows })` | defines `<exp-devtools>` (or `<prefix-devtools>`); returns the tag name, or undefined when `enabled` is not true; again with the same store a no-op, with another store it throws |
| `mountDevtoolsOverlay(options)` | defines the element and puts one at the end of the body; returns it, or undefined when disabled |
| `redactVariables(value, extraWords)` | a copy with secret values replaced by `[redacted]` |
| `isSecretName(name, extraWords)` | whether a variable name contains a secret word (token, password, key, session, refresh ...) |
| `isSecretValue(value)` | whether a string looks like an API key, a bearer header or a JWT |
| `documentHash(text)` | the first 16 hex digits of the SHA-256 of a document |
| `operationNameOf(document)` | the name of the first operation of a document |
| `parseHotkey(text)` | reads `Alt+Shift+E` into modifiers and a key |
| `main(argv, env, io)` from `@exponentialcms/devtools/cli` | the command line as a function (exit code), for scripts and tests |
| `checkUrl(url)` from `@exponentialcms/devtools/cli` | https, or http on exactly localhost, 127.0.0.0/8 or [::1], no credentials in the address |

## Commands

| Command | Prints |
|---|---|
| `ping <url>` | siteaccess, languages, schema hash (and a warning when the header and the answer disagree), status, time, request id, rate limit |
| `query <url> --query <doc>` or `--file <f>` | data, cache tags, cache state, rate limit, schema, request id, errors with their codes; `--variables <json>`, `--operation-name` |
| `tags <url> <urlAlias>` | the node and the cache tags of its page (`""` is the root); `--language` |
| `events <url>` | the event feed of `/api/graphql/subscribe`, one line per event, resumed with Last-Event-ID; `--last-event-id`, `--max-events`, `--query`/`--file` for another subscription |
| `verify-webhook --secret-file <f> --timestamp <t> --signature <s> < body` | whether a captured delivery is signed with the secret; `--tolerance <seconds>` for an older capture |

Exit codes: 0 done, 1 the site said no (errors, no node, a bad signature), 2 a usage error (also extra arguments),
130 stopped with Ctrl+C (which aborts the running request or the event feed).

## Security

- **Development only.** The overlay shows what your app asks for and what the site answers. `enabled` is required and
  must be `true` for anything to happen; derive it from your build (`process.env.NODE_ENV !== 'production'`,
  `import.meta.env.DEV`), so a production bundle never mounts it. Tree shaking drops the overlay when it is not
  imported.
- **Closed by default**, and a closed panel holds no server data in the DOM. Every value is written with
  `textContent`; no HTML from the server is ever inserted. The panel's CSS lives in its shadow root (or, without
  shadow DOM, every selector starts with the element's name), so it never styles the host page. Defining the element
  a second time with another store throws instead of showing the wrong requests.
- **No secrets recorded.** The middleware never reads the `Authorization` header, and never keeps a request body:
  retries are matched by a hash of it. Variables are not recorded unless `captureVariables: true`. Then a value is
  replaced by `[redacted]` when its name contains, in any case, one of: token, password, passwd, pass, pwd, secret,
  key, auth, authorization, cookie, credential, session, sessionid, sid, jwt, otp, pin, signature, refresh (so
  `refreshToken`, `X-Api-Key` and `SessionID` are covered, and `keywords` is hidden too, on purpose), or when the
  value looks like an API key (`expk_...`), a bearer header (`Bearer ...`) or a JWT (`eyJ...`). Add your own words
  with `redactWords`. Keys such as `__proto__` are copied as plain data and never change a prototype.
- **The command line keeps keys out of argv.** `--key`, `--token`, `--secret` and the like are refused, and so is any
  argument that contains `expk_` (without repeating it): arguments end up in the shell history and the process list.
  Use `--key-file` or `EXPONENTIAL_API_KEY` (and `--secret-file` for a webhook secret); a key or secret file that its
  group or others can read gives a warning (not on Windows). Keys are never printed.
- **https only**, except exactly `localhost`, `127.0.0.0/8` and `[::1]`; an address with a user name or password is
  refused.
- **Values as variables.** `tags` sends the url alias as a GraphQL variable, and `query` takes `--variables`; nothing
  is pasted into a document.
- **Webhook bodies as bytes.** `verify-webhook` checks the exact bytes on stdin (and refuses to wait on a terminal);
  save the body as it arrived, not parsed and written again.

More in [docs/guide.md](docs/guide.md).

## License

Available under the MIT License, the GNU Lesser General Public License v2.1 or later, or the GNU General Public
License v2.0 or later, at your choice: `MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later`.

Copyright (c) 2026 7x (se7enx.com); Copyright (C) Exponential Foundation and 7x. See [LICENSING.md](LICENSING.md)
and the license texts [LICENSE-MIT](LICENSE-MIT), [LICENSE-LGPL-2.1-or-later](LICENSE-LGPL-2.1-or-later) and
[LICENSE-GPL-2.0-or-later](LICENSE-GPL-2.0-or-later).

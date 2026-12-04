# @exponentialcms/devtools

Developer tools for the [Exponential CMS](https://github.com/se7enxweb/exponential) TypeScript SDK, without a browser
extension: a client middleware that records each request (operation, document hash, status, duration, retries, cache
tags, schema hash, request id, cache state, rate limit, GraphQL error codes) into a bounded store, an `<exp-devtools>`
overlay that shows it over the page during development, and the `exponential-devtools` command line. TypeScript, ESM
and CommonJS, Node 20+, no runtime dependencies.

> Status: 1.0.0, not published yet. Peer: `@exponentialcms/client`.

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
| `summarize(storeOrSnapshot, { top })` | counts, the slowest requests, the most frequent tags, error codes, operations with average times, cache states, schema hashes |
| `defineDevtoolsOverlay({ store, enabled, prefix, hotkey, window, rows })` | defines `<exp-devtools>` (or `<prefix-devtools>`); returns the tag name, or undefined when `enabled` is not true |
| `mountDevtoolsOverlay(options)` | defines the element and puts one at the end of the body; returns it, or undefined when disabled |
| `redactVariables(value, extraWords)` | a copy with secret values replaced by `[redacted]` |
| `isSecretName(name, extraWords)` | whether a variable name marks a secret (token, password, secret, key ...) |
| `documentHash(text)` | the first 16 hex digits of the SHA-256 of a document |
| `operationNameOf(document)` | the name of the first operation of a document |
| `parseHotkey(text)` | reads `Alt+Shift+E` into modifiers and a key |
| `main(argv, env, io)` from `@exponentialcms/devtools/cli` | the command line as a function (exit code), for scripts and tests |
| `checkUrl(url)` from `@exponentialcms/devtools/cli` | https, or http on localhost only, no credentials in the address |

## Commands

| Command | Prints |
|---|---|
| `ping <url>` | siteaccess, languages, schema hash (and a warning when the header and the answer disagree), status, time, request id, rate limit |
| `query <url> --query <doc>` or `--file <f>` | data, cache tags, cache state, rate limit, schema, request id, errors with their codes; `--variables <json>`, `--operation-name` |
| `tags <url> <urlAlias>` | the node and the cache tags of its page (`""` is the root); `--language` |
| `events <url>` | the event feed of `/api/graphql/subscribe`, one line per event, resumed with Last-Event-ID; `--last-event-id`, `--max-events`, `--query`/`--file` for another subscription |
| `verify-webhook --secret-file <f> --timestamp <t> --signature <s> < body` | whether a captured delivery is signed with the secret; `--tolerance <seconds>` for an older capture |

Exit codes: 0 done, 1 the site said no (errors, no node, a bad signature), 2 a usage error.

## Security

- **Development only.** The overlay shows what your app asks for and what the site answers. `enabled` is required and
  must be `true` for anything to happen; derive it from your build (`process.env.NODE_ENV !== 'production'`,
  `import.meta.env.DEV`), so a production bundle never mounts it. Tree shaking drops the overlay when it is not
  imported.
- **Closed by default**, and a closed panel holds no server data in the DOM. Every value is written with
  `textContent`; no HTML from the server is ever inserted.
- **No secrets recorded.** The middleware never reads the `Authorization` header. Variables are not recorded unless
  `captureVariables: true`, and then every value under a name like token, password, secret, key, authorization,
  cookie or credential, and every string that looks like an API key (`expk_...`) or a bearer token, becomes
  `[redacted]`. Add your own words with `redactWords`.
- **The command line keeps keys out of argv.** `--key`, `--token`, `--secret` and the like are refused: arguments end
  up in the shell history and the process list. Use `--key-file` or `EXPONENTIAL_API_KEY` (and `--secret-file` for a
  webhook secret). Keys are never printed.
- **https only**, except `localhost`, `*.localhost`, `127.0.0.1` and `::1`; an address with a user name or password is
  refused.
- **Values as variables.** `tags` sends the url alias as a GraphQL variable, and `query` takes `--variables`; nothing
  is pasted into a document.
- **Webhook bodies as bytes.** `verify-webhook` checks the exact bytes on stdin; save the body as it arrived, not
  parsed and written again.

More in [docs/guide.md](docs/guide.md).

## License

GNU General Public License v2.0 or (at your option) any later version. Copyright (C) Exponential Foundation and 7x.

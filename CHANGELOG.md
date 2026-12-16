# Changelog

## 1.0.3 (2026-12-10)

- Updated: Published from GitHub Actions with npm provenance: the package page on npmjs.com links the commit
  and the workflow run that built this version. The code is the same as in 1.0.2.

## 1.0.2 (2026-12-09)

The first release on npm. The GitHub tag v1.0.0 marks an earlier state of this work and was never published
to npm; everything since the start of the package is listed here.

- Updated: The license expression is `MIT OR LGPL-2.1-or-later OR GPL-2.0-or-later`, in that order everywhere.
  LICENSING.md explains the choice, the texts are in the root (LICENSE-*) and in LICENSES/ with REUSE.toml, so
  GitHub and npm both detect the licenses.
- Added: `npm run docs:api` writes docs/api-reference.md from the TSDoc of every export of both entry points
  (`@exponentialcms/devtools` and `@exponentialcms/devtools/cli`); every export has a summary and a type-checked
  example. `npm run docs:check` fails CI when the reference is out of date or a code block of the README or docs/
  does not compile.
- Updated: The README follows the SDK's standard: install, quick start, API reference, configuration tables, errors,
  a runtime compatibility table that claims CI only for Node.js 20, 22 and 24, security, related packages.
- Updated: The release gates block CI (`gates-blocking: true`).
- Added: CONTRIBUTING.md, and the release workflow: a tag `v<version>` on main publishes the package to npm with
  provenance after the release gates (metadata, license, docs, npm pack contents, publint, Are the types wrong?).
- Added: per-component inspection: the middleware records `meta.component` and `meta.label` of a request
  (`RequestOptions.meta` of the client, never sent to the server); `groupByComponent()` and `summarize().components`
  give per component its requests, the union of cache tags, the schema hashes, the last request id and the errors;
  the overlay has a Components view and a component column in the log.

- Added: `devtoolsMiddleware()`: a client middleware that records each request (operation, document hash, status,
  duration, retries, cache tags, schema hash, request id, cache state, rate limit, GraphQL error codes) without the
  Authorization header and without keeping request bodies (retries are matched by a hash), and variables only on
  request, with secrets redacted by name (token, password, key, session, refresh, otp, pin ... in any case, also inside
  longer names) and by value (API keys, bearer headers, JWTs); `__proto__` keys stay plain data.
- Added: `createDevtoolsStore()`: a bounded ring buffer with subscribe, snapshot and clear, and a warning event when
  the schema hash changes; `summarize()` for the slowest requests, the most frequent tags and the errors.
- Added: `<exp-devtools>` (`defineDevtoolsOverlay()`, `mountDevtoolsOverlay()`): a framework-free overlay for
  development, closed by default, opened with a button or Alt+Shift+E, rendering only with textContent, its CSS kept
  in a shadow root (or scoped to the element), refusing to mount unless `enabled` is true, and refusing a second
  definition for another store.
- Added: The `exponential-devtools` command line: `ping`, `query`, `tags`, `events` (with Last-Event-ID resume) and
  `verify-webhook`; keys only from `--key-file` or `EXPONENTIAL_API_KEY` (any argument containing `expk_` is refused,
  open key files are warned about), https except exactly localhost, 127.0.0.0/8 and [::1], extra arguments refused,
  Ctrl+C aborting requests with exit code 130, `--json` output.
- Added: `main(argv, env, io)` and `checkUrl()` from `@exponentialcms/devtools/cli`.
- Added: A contract test of the command line and the middleware against a real site (`npm run test:contract` with
  `EXPONENTIAL_CONTRACT_URL`).

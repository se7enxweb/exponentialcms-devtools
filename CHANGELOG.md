# Changelog

## 1.0.0 (not released yet)

- Added: `devtoolsMiddleware()`: a client middleware that records each request (operation, document hash, status,
  duration, retries, cache tags, schema hash, request id, cache state, rate limit, GraphQL error codes) without the
  Authorization header, and variables only on request with secrets redacted.
- Added: `createDevtoolsStore()`: a bounded ring buffer with subscribe, snapshot and clear, and a warning event when
  the schema hash changes; `summarize()` for the slowest requests, the most frequent tags and the errors.
- Added: `<exp-devtools>` (`defineDevtoolsOverlay()`, `mountDevtoolsOverlay()`): a framework-free overlay for
  development, closed by default, opened with a button or Alt+Shift+E, rendering only with textContent, and refusing
  to mount unless `enabled` is true.
- Added: The `exponential-devtools` command line: `ping`, `query`, `tags`, `events` (with Last-Event-ID resume) and
  `verify-webhook`; keys only from `--key-file` or `EXPONENTIAL_API_KEY`, https except localhost, `--json` output.
- Added: `main(argv, env, io)` and `checkUrl()` from `@exponentialcms/devtools/cli`.
- Added: A contract test of the command line and the middleware against a real site (`npm run test:contract` with
  `EXPONENTIAL_CONTRACT_URL`).

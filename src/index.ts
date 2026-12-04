/**
 * @exponentialcms/devtools: an inspector for developers using the Exponential TypeScript SDK, without a browser
 * extension. A client middleware records each request into a bounded store; `<exp-devtools>` shows it over the page
 * (development only); the `exponential-devtools` command line pings a site, runs queries, lists cache tags, follows
 * the event feed and checks captured webhooks (import it from `@exponentialcms/devtools/cli`).
 *
 *   import { devtoolsMiddleware, mountDevtoolsOverlay } from '@exponentialcms/devtools';
 *   const devtools = devtoolsMiddleware();
 *   const client = createClient({ url, middleware: [devtools] });
 *   mountDevtoolsOverlay({ store: devtools.store, enabled: import.meta.env.DEV });
 */

export { createDevtoolsStore, groupByComponent, summarize } from './store.js';
export type {
  DevtoolsComponentSummary,
  DevtoolsEntry,
  DevtoolsEntryInit,
  DevtoolsEvent,
  DevtoolsListener,
  DevtoolsRateLimit,
  DevtoolsSnapshot,
  DevtoolsStore,
  DevtoolsStoreOptions,
  DevtoolsSummary,
} from './store.js';
export { REDACTED, REDACTED_WORDS, devtoolsMiddleware, documentHash, isSecretName, isSecretValue, metaOf, operationNameOf, redactVariables } from './middleware.js';
export type { DevtoolsMiddleware, DevtoolsMiddlewareOptions } from './middleware.js';
export { defineDevtoolsOverlay, mountDevtoolsOverlay, parseHotkey } from './overlay.js';
export type { DevtoolsOverlayElement, DevtoolsOverlayOptions, DevtoolsOverlayView, OverlayWindowLike } from './overlay.js';

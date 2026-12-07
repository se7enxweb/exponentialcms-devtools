/**
 * `<exp-devtools>`: a small panel over the page with the request log, the cache tags, the schema hash and the
 * errors of a devtools store, per request or per component (the "Components" view groups the requests by the
 * `meta.component` they were sent with). Framework-free (a custom element), for development only: it refuses to mount unless
 * `enabled` is true, it is closed until opened (a button or the keyboard), and every value of the server is written
 * with textContent, never as HTML.
 *
 * The element class is made when defineDevtoolsOverlay() runs, from the HTMLElement of the window it is given, so
 * importing this module touches no DOM (server rendering, tests with linkedom).
 */

import { summarize, type DevtoolsComponentSummary, type DevtoolsEntry, type DevtoolsSnapshot, type DevtoolsStore } from './store.js';

/**
 * The two views of the panel: the request log, or the requests grouped by component.
 *
 * @example
 * ```ts
 * import { mountDevtoolsOverlay, type DevtoolsOverlayView } from '@exponentialcms/devtools';
 *
 * const view: DevtoolsOverlayView = 'components';
 * const panel = mountDevtoolsOverlay({ store: devtools.store, enabled: true });
 * if (panel) panel.view = view;
 * ```
 */
export type DevtoolsOverlayView = 'requests' | 'components';

/**
 * What the overlay needs of a window (the browser's, or one of linkedom or happy-dom).
 *
 * @example
 * ```ts
 * import { mountDevtoolsOverlay, type OverlayWindowLike } from '@exponentialcms/devtools';
 *
 * // in a test: a window of linkedom or happy-dom instead of the browser's
 * declare const testWindow: OverlayWindowLike;
 * const panel = mountDevtoolsOverlay({ store: devtools.store, enabled: true, window: testWindow });
 * ```
 */
export interface OverlayWindowLike {
  customElements: CustomElementRegistry;
  HTMLElement: typeof HTMLElement;
  document: Document;
  addEventListener(type: 'keydown', listener: (event: KeyboardEvent) => void): void;
  removeEventListener(type: 'keydown', listener: (event: KeyboardEvent) => void): void;
}

/**
 * Options of {@link defineDevtoolsOverlay} and {@link mountDevtoolsOverlay}.
 *
 * @example
 * ```ts
 * import { mountDevtoolsOverlay, type DevtoolsOverlayOptions } from '@exponentialcms/devtools';
 *
 * const options: DevtoolsOverlayOptions = {
 *   store: devtools.store,
 *   enabled: process.env.NODE_ENV !== 'production',
 *   hotkey: 'Ctrl+Shift+D',
 *   rows: 100,
 * };
 * mountDevtoolsOverlay(options);
 * ```
 */
export interface DevtoolsOverlayOptions {
  /** The store the middleware writes to. */
  store: DevtoolsStore;
  /**
   * Whether the overlay may exist at all. Required, so the choice is made in code:
   * `enabled: process.env.NODE_ENV !== 'production'` (or `import.meta.env.DEV`). false: nothing is defined.
   */
  enabled: boolean;
  /** The prefix of the tag name (default "exp": `<exp-devtools>`). */
  prefix?: string;
  /** The keys that open and close the panel (default "Alt+Shift+E"). */
  hotkey?: string;
  /** The window (default: globalThis). */
  window?: OverlayWindowLike;
  /** How many requests the log shows, newest first (default 50). */
  rows?: number;
}

/**
 * The element: `open`, `toggle()`, the view, and the entry shown in detail.
 *
 * @example
 * ```ts
 * import { mountDevtoolsOverlay } from '@exponentialcms/devtools';
 *
 * const panel = mountDevtoolsOverlay({ store: devtools.store, enabled: true });
 * panel?.toggle(true);
 * panel?.select(devtools.store.snapshot().entries.at(-1)?.id);
 * ```
 */
export interface DevtoolsOverlayElement extends HTMLElement {
  open: boolean;
  /** "requests" (the log, the default) or "components" (per component: requests, tags, schema, request id, errors). */
  view: DevtoolsOverlayView;
  toggle(force?: boolean): void;
  /** Shows one request in detail (its id), or none. */
  select(id: number | undefined): void;
}

interface Hotkey {
  alt: boolean;
  shift: boolean;
  ctrl: boolean;
  meta: boolean;
  key: string;
}

/**
 * Reads "Alt+Shift+E" into its modifiers and key; throws on a key it cannot read.
 *
 * @example
 * ```ts
 * import { parseHotkey } from '@exponentialcms/devtools';
 *
 * parseHotkey('Ctrl+Shift+D'); // { ctrl: true, shift: true, alt: false, meta: false, key: 'd' }
 * ```
 */
export function parseHotkey(text: string): Hotkey {
  const parts = text.split('+').map((p) => p.trim().toLowerCase()).filter((p) => p !== '');
  const key = parts.pop();
  if (!key || !/^[a-z0-9]$|^f([1-9]|1[0-2])$/.test(key)) {
    throw new TypeError(`Cannot read the hotkey "${text}": end it with a letter, a digit or F1 to F12`);
  }
  const hotkey: Hotkey = { alt: false, shift: false, ctrl: false, meta: false, key };
  for (const part of parts) {
    if (part === 'alt' || part === 'option') hotkey.alt = true;
    else if (part === 'shift') hotkey.shift = true;
    else if (part === 'ctrl' || part === 'control') hotkey.ctrl = true;
    else if (part === 'meta' || part === 'cmd' || part === 'command') hotkey.meta = true;
    else throw new TypeError(`Cannot read the hotkey "${text}": unknown modifier ${part}`);
  }
  return hotkey;
}

function matches(hotkey: Hotkey, event: KeyboardEvent): boolean {
  if (event.altKey !== hotkey.alt || event.shiftKey !== hotkey.shift || event.ctrlKey !== hotkey.ctrl || event.metaKey !== hotkey.meta) {
    return false;
  }
  // the code is the key's place (Alt+Shift+E types another character on a Mac); the key is the fallback
  const code = typeof event.code === 'string' ? event.code.toLowerCase() : '';
  return code === `key${hotkey.key}` || code === `digit${hotkey.key}` || code === hotkey.key || (event.key ?? '').toLowerCase() === hotkey.key;
}

/**
 * The overlay's CSS. In a shadow root (`scope` empty) it cannot reach the page; without one (`scope` is the tag
 * name) every selector starts with the tag name, so it styles only the inside of the element, never the host page.
 */
export function overlayStyle(scope: string): string {
  const s = scope === '' ? '' : `${scope} `;
  return `
${scope === '' ? ':host' : scope} { all: initial; }
${s}.panel, ${s}.toggle { font: 12px/1.4 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; color: var(--fg); }
${s}.root { --bg: #ffffff; --fg: #1f2328; --muted: #59636e; --line: #d1d9e0; --accent: #0b5cad; --bad: #b3261e; --warn: #8a5a00;
  position: fixed; right: 12px; bottom: 12px; z-index: 2147483000; }
@media (prefers-color-scheme: dark) {
  ${s}.root { --bg: #151b23; --fg: #e6edf3; --muted: #9198a1; --line: #3d444d; --accent: #6cb6ff; --bad: #ff8182; --warn: #e3b341; }
}
${s}.toggle { background: var(--bg); border: 1px solid var(--line); border-radius: 6px; padding: 4px 8px; cursor: pointer; }
${s}.toggle[data-errors="true"] { border-color: var(--bad); }
${s}.toggle:focus-visible, ${s}.panel button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
${s}.panel { position: absolute; right: 0; bottom: 32px; width: min(720px, calc(100vw - 24px)); max-height: min(70vh, 560px);
  overflow: auto; background: var(--bg); border: 1px solid var(--line); border-radius: 8px; padding: 8px; box-sizing: border-box; }
${s}.panel[hidden] { display: none; }
${s}.bar { display: flex; gap: 8px; align-items: center; flex-wrap: wrap; margin-bottom: 6px; }
${s}.bar .grow { flex: 1; }
${s}.muted { color: var(--muted); }
${s}.panel h2 { font-size: 12px; margin: 8px 0 4px; }
${s}.panel h3 { font-size: 12px; margin: 8px 0 2px; }
${s}.panel section.component { border-top: 1px solid var(--line); padding-top: 2px; }
${s}.panel section.component.error h3 { color: var(--bad); }
${s}.bar button[aria-pressed="true"] { border-color: var(--accent); color: var(--accent); }
${s}.panel table { border-collapse: collapse; width: 100%; }
${s}.panel th, ${s}.panel td { text-align: left; padding: 2px 6px; border-bottom: 1px solid var(--line); white-space: nowrap; }
${s}.panel td.op { white-space: normal; word-break: break-all; }
${s}.panel tr.error td { color: var(--bad); }
${s}.panel tr[aria-selected="true"] td { background: color-mix(in srgb, var(--accent) 14%, transparent); }
${s}.panel tbody tr { cursor: pointer; }
${s}.panel ul { margin: 0; padding-left: 16px; }
${s}.panel li.warning { color: var(--warn); }
${s}.panel .tags { display: flex; flex-wrap: wrap; gap: 4px; padding: 0; list-style: none; }
${s}.panel .tags li { border: 1px solid var(--line); border-radius: 4px; padding: 0 4px; }
${s}.panel pre { white-space: pre-wrap; word-break: break-all; margin: 4px 0; }
${s}.panel button { font: inherit; color: inherit; background: transparent; border: 1px solid var(--line); border-radius: 4px; cursor: pointer; padding: 1px 6px; }
`;
}

/** The store each element name was defined for, per registry: defining again must use the same store. */
const definedStores = new WeakMap<CustomElementRegistry, Map<string, DevtoolsStore>>();

function shortHash(hash: string | undefined): string {
  return hash ? hash.slice(0, 12) : '-';
}

function el<K extends keyof HTMLElementTagNameMap>(doc: Document, tag: K, text?: string, className?: string): HTMLElementTagNameMap[K] {
  const node = doc.createElement(tag);
  if (text !== undefined) {
    node.textContent = text;
  }
  if (className) {
    node.setAttribute('class', className);
  }
  return node;
}

function rateText(entry: Readonly<DevtoolsEntry>): string {
  const r = entry.rateLimit;
  if (r.limit === undefined && r.remaining === undefined) {
    return '-';
  }
  return `${r.remaining ?? '?'}/${r.limit ?? '?'}${r.resetSeconds !== undefined ? `, reset ${r.resetSeconds}s` : ''}`;
}

/**
 * Defines `<exp-devtools>` (or `<prefix-devtools>`) for a store and returns its tag name; returns undefined and
 * defines nothing when `enabled` is false. Put the element on the page yourself, or use mountDevtoolsOverlay().
 *
 * @example
 * ```ts
 * import { defineDevtoolsOverlay } from '@exponentialcms/devtools';
 *
 * const tag = defineDevtoolsOverlay({ store: devtools.store, enabled: process.env.NODE_ENV !== 'production' });
 * if (tag) document.body.append(document.createElement(tag));
 * ```
 */
export function defineDevtoolsOverlay(options: DevtoolsOverlayOptions): string | undefined {
  if (options.enabled !== true) {
    return undefined;
  }
  const prefix = options.prefix ?? 'exp';
  if (!/^[a-z][a-z0-9]*(-[a-z0-9]+)*$/.test(prefix)) {
    throw new TypeError(`The prefix "${prefix}" is not a valid start of a custom element name`);
  }
  const name = `${prefix}-devtools`;
  const win = options.window ?? (globalThis as unknown as Partial<OverlayWindowLike>);
  if (!win.customElements || !win.HTMLElement) {
    throw new TypeError('No custom elements here: run the overlay in a browser, or pass options.window');
  }
  const stores = definedStores.get(win.customElements) ?? new Map<string, DevtoolsStore>();
  if (win.customElements.get(name)) {
    // the same call again is harmless; another store (or an element of someone else) under this name is a mistake
    if (stores.get(name) === options.store) {
      return name;
    }
    throw new TypeError(`<${name}> is already defined ${stores.has(name) ? 'for another store' : 'by other code'}: use another prefix`);
  }
  const windowRef = win as OverlayWindowLike;
  const store = options.store;
  const hotkey = parseHotkey(options.hotkey ?? 'Alt+Shift+E');
  const rows = options.rows !== undefined && Number.isInteger(options.rows) && options.rows > 0 ? options.rows : 50;

  class DevtoolsOverlay extends windowRef.HTMLElement implements DevtoolsOverlayElement {
    private root: ShadowRoot | HTMLElement | undefined;
    private toggleButton: HTMLButtonElement | undefined;
    private panel: HTMLElement | undefined;
    private unsubscribe: (() => void) | undefined;
    private scheduled = false;
    private selected: number | undefined;
    private isOpen = false;
    private currentView: DevtoolsOverlayView = 'requests';
    private readonly onKey = (event: KeyboardEvent): void => {
      if (matches(hotkey, event)) {
        event.preventDefault();
        this.toggle();
      } else if (event.key === 'Escape' && this.isOpen) {
        this.toggle(false);
      }
    };

    get open(): boolean {
      return this.isOpen;
    }

    set open(value: boolean) {
      this.toggle(Boolean(value));
    }

    get view(): DevtoolsOverlayView {
      return this.currentView;
    }

    set view(value: DevtoolsOverlayView) {
      this.currentView = value === 'components' ? 'components' : 'requests';
      this.render();
    }

    connectedCallback(): void {
      if (!this.root) {
        this.build();
      }
      windowRef.addEventListener('keydown', this.onKey);
      this.unsubscribe = store.subscribe(() => this.schedule());
      this.render();
    }

    disconnectedCallback(): void {
      windowRef.removeEventListener('keydown', this.onKey);
      this.unsubscribe?.();
      this.unsubscribe = undefined;
    }

    toggle(force?: boolean): void {
      this.isOpen = force ?? !this.isOpen;
      if (this.isOpen) {
        this.setAttribute('open', '');
      } else {
        this.removeAttribute('open');
      }
      this.render();
    }

    select(id: number | undefined): void {
      this.selected = id;
      this.render();
    }

    private build(): void {
      const doc = this.ownerDocument;
      const root: ShadowRoot | HTMLElement = typeof this.attachShadow === 'function' ? this.attachShadow({ mode: 'open' }) : this;
      const style = el(doc, 'style', overlayStyle(root === this ? name : ''));
      const wrap = el(doc, 'div', undefined, 'root');
      const button = el(doc, 'button', 'Exp', 'toggle');
      button.setAttribute('type', 'button');
      button.setAttribute('aria-expanded', 'false');
      button.setAttribute('aria-controls', 'exp-devtools-panel');
      button.setAttribute('title', `Exponential devtools (${options.hotkey ?? 'Alt+Shift+E'})`);
      button.addEventListener('click', () => this.toggle());
      const panel = el(doc, 'section', undefined, 'panel');
      panel.setAttribute('id', 'exp-devtools-panel');
      panel.setAttribute('aria-label', 'Exponential devtools');
      panel.setAttribute('hidden', '');
      wrap.append(button, panel);
      root.append(style, wrap);
      this.root = root;
      this.toggleButton = button;
      this.panel = panel;
    }

    private schedule(): void {
      if (this.scheduled) {
        return;
      }
      this.scheduled = true;
      queueMicrotask(() => {
        this.scheduled = false;
        if (this.isConnected) {
          this.render();
        }
      });
    }

    private render(): void {
      const button = this.toggleButton;
      const panel = this.panel;
      if (!button || !panel) {
        return;
      }
      const snap = store.snapshot();
      const errors = snap.entries.filter((e) => e.state === 'error').length;
      button.textContent = `Exp ${snap.entries.length}${errors > 0 ? ` / ${errors} err` : ''}`;
      button.setAttribute('data-errors', errors > 0 ? 'true' : 'false');
      button.setAttribute('aria-expanded', this.isOpen ? 'true' : 'false');
      if (this.isOpen) {
        panel.removeAttribute('hidden');
      } else {
        panel.setAttribute('hidden', '');
      }
      if (!this.isOpen) {
        // a closed panel holds nothing: no server data in the page until a developer asks for it
        panel.replaceChildren();
        return;
      }
      panel.replaceChildren(...this.sections(snap));
    }

    private sections(snap: DevtoolsSnapshot): Node[] {
      const doc = this.ownerDocument;
      const out: Node[] = [];
      const bar = el(doc, 'div', undefined, 'bar');
      bar.append(
        el(doc, 'strong', 'Exponential devtools'),
        el(doc, 'span', `schema ${shortHash(snap.schemaHash)}`, 'schema'),
        el(doc, 'span', `${snap.entries.length} requests${snap.dropped > 0 ? ` (${snap.dropped} older dropped)` : ''}`, 'muted'),
        el(doc, 'span', undefined, 'grow'),
      );
      for (const [view, title] of [['requests', 'Requests'], ['components', 'Components']] as const) {
        const tab = el(doc, 'button', title, `view-${view}`);
        tab.setAttribute('type', 'button');
        tab.setAttribute('aria-pressed', this.currentView === view ? 'true' : 'false');
        tab.addEventListener('click', () => {
          this.view = view;
        });
        bar.append(tab);
      }
      const clear = el(doc, 'button', 'Clear', 'clear');
      clear.setAttribute('type', 'button');
      clear.addEventListener('click', () => {
        this.selected = undefined;
        store.clear();
      });
      const close = el(doc, 'button', 'Close', 'close');
      close.setAttribute('type', 'button');
      close.addEventListener('click', () => this.toggle(false));
      bar.append(clear, close);
      out.push(bar);

      if (snap.events.length > 0) {
        out.push(el(doc, 'h2', 'Events'));
        const list = el(doc, 'ul', undefined, 'events');
        for (const event of [...snap.events].reverse()) {
          list.append(el(doc, 'li', event.message, event.level));
        }
        out.push(list);
      }

      if (this.currentView === 'components') {
        out.push(...this.components(snap));
        return out;
      }

      out.push(el(doc, 'h2', 'Requests'));
      const table = el(doc, 'table', undefined, 'log');
      const head = el(doc, 'tr');
      for (const title of ['#', 'operation', 'component', 'status', 'ms', 'cache', 'retries', 'tags', 'errors']) {
        head.append(el(doc, 'th', title));
      }
      const thead = el(doc, 'thead');
      thead.append(head);
      const body = el(doc, 'tbody');
      for (const entry of snap.entries.slice(-rows).reverse()) {
        const row = el(doc, 'tr', undefined, entry.state === 'error' ? 'error' : entry.state);
        row.setAttribute('data-id', String(entry.id));
        row.setAttribute('aria-selected', entry.id === this.selected ? 'true' : 'false');
        row.setAttribute('tabindex', '0');
        const pick = (): void => this.select(entry.id === this.selected ? undefined : entry.id);
        row.addEventListener('click', pick);
        row.addEventListener('keydown', (event: KeyboardEvent) => {
          if (event.key === 'Enter' || event.key === ' ') {
            event.preventDefault();
            pick();
          }
        });
        row.append(
          el(doc, 'td', String(entry.id)),
          el(doc, 'td', entry.operationName ?? entry.persistedId ?? (entry.documentHash ? `#${entry.documentHash}` : '-'), 'op'),
          el(doc, 'td', entry.component ?? '-', 'component'),
          el(doc, 'td', entry.state === 'pending' ? '...' : String(entry.status ?? entry.errorKind ?? '-')),
          el(doc, 'td', entry.durationMs === undefined ? '-' : String(entry.durationMs)),
          el(doc, 'td', entry.cacheState ?? '-'),
          el(doc, 'td', String(entry.retries)),
          el(doc, 'td', String(entry.cacheTags.length)),
          el(doc, 'td', entry.errorCodes.join(' ') || (entry.state === 'error' ? entry.errorKind ?? 'error' : '')),
        );
        body.append(row);
      }
      table.append(thead, body);
      out.push(table);

      const selected = this.selected === undefined ? undefined : snap.entries.find((e) => e.id === this.selected);
      if (selected) {
        out.push(...this.detail(selected));
      }

      const summary = summarize(snap, { top: 8 });
      if (summary.tags.length > 0) {
        out.push(el(doc, 'h2', 'Most frequent tags'));
        const tags = el(doc, 'ul', undefined, 'tags top-tags');
        for (const { tag, count } of summary.tags) {
          tags.append(el(doc, 'li', `${tag} ${count}`));
        }
        out.push(tags);
      }
      if (summary.errorCodes.length > 0) {
        out.push(el(doc, 'h2', 'Errors'));
        const list = el(doc, 'ul', undefined, 'error-codes');
        for (const { code, count } of summary.errorCodes) {
          list.append(el(doc, 'li', `${code} ${count}`));
        }
        out.push(list);
      }
      return out;
    }

    /** The Components view: per component its requests, cache tags, schema hashes, last request id and errors. */
    private components(snap: DevtoolsSnapshot): Node[] {
      const doc = this.ownerDocument;
      const groups = summarize(snap).components;
      const out: Node[] = [el(doc, 'h2', 'Components')];
      if (groups.length === 0) {
        out.push(el(doc, 'p', 'No requests yet.', 'muted'));
        return out;
      }
      if (groups.every((g) => g.component === undefined)) {
        out.push(el(doc, 'p', 'No request named its component: pass meta: { component } (useQuery: devtoolsLabel).', 'muted'));
      }
      for (const group of groups) {
        out.push(this.component(group));
      }
      return out;
    }

    private component(group: DevtoolsComponentSummary): HTMLElement {
      const doc = this.ownerDocument;
      const section = el(doc, 'section', undefined, group.errors > 0 ? 'component error' : 'component');
      if (group.component !== undefined) {
        section.setAttribute('data-component', group.component);
      }
      section.append(el(doc, 'h3', group.component ?? '(no component)'));
      const counts = [`${group.count} requests`];
      if (group.pending > 0) counts.push(`${group.pending} pending`);
      if (group.errors > 0) counts.push(`${group.errors} errors`);
      if (group.retries > 0) counts.push(`${group.retries} retries`);
      const facts: [string, string][] = [
        ['requests', counts.join(', ')],
        ['schema', group.schemaHashes.length > 0 ? group.schemaHashes.join(', ') : '-'],
        ['last request id', group.lastRequestId ?? '-'],
        ['average', group.averageMs === undefined ? '-' : `${group.averageMs} ms`],
      ];
      if (group.labels.length > 0) {
        facts.push(['labels', group.labels.join(', ')]);
      }
      if (group.errorCodes.length > 0) {
        facts.push(['errors', group.errorCodes.map(({ code, count }) => `${code} ${count}`).join(', ')]);
        facts.push(['last error', group.lastError ?? '-']);
      }
      const list = el(doc, 'ul', undefined, 'component-facts');
      for (const [label, value] of facts) {
        list.append(el(doc, 'li', `${label}: ${value}`));
      }
      section.append(list);
      if (group.cacheTags.length > 0) {
        const tags = el(doc, 'ul', undefined, 'tags component-tags');
        for (const tag of group.cacheTags) {
          tags.append(el(doc, 'li', tag));
        }
        section.append(tags);
      }
      // the newest requests of the component, each a link to its detail in the log
      const links = el(doc, 'div', undefined, 'bar component-requests');
      for (const id of group.entryIds.slice(-rows).reverse().slice(0, 10)) {
        const link = el(doc, 'button', `#${id}`);
        link.setAttribute('type', 'button');
        link.setAttribute('data-id', String(id));
        link.addEventListener('click', () => {
          this.selected = id;
          this.view = 'requests';
        });
        links.append(link);
      }
      section.append(links);
      return section;
    }

    private detail(entry: Readonly<DevtoolsEntry>): Node[] {
      const doc = this.ownerDocument;
      const out: Node[] = [el(doc, 'h2', `Request #${entry.id}`)];
      const facts: [string, string][] = [
        ['method', `${entry.method} ${entry.endpoint}`],
        ['component', entry.component ?? '-'],
        ['label', entry.label ?? '-'],
        ['document', entry.documentHash ?? '-'],
        ['persisted', entry.persistedId ?? '-'],
        ['request id', entry.requestId ?? '-'],
        ['schema', entry.schemaHash ?? '-'],
        ['rate limit', rateText(entry)],
        ['error', entry.errorMessage ?? '-'],
      ];
      const list = el(doc, 'ul', undefined, 'detail');
      for (const [label, value] of facts) {
        list.append(el(doc, 'li', `${label}: ${value}`));
      }
      out.push(list);
      if (entry.cacheTags.length > 0) {
        const tags = el(doc, 'ul', undefined, 'tags');
        for (const tag of entry.cacheTags) {
          tags.append(el(doc, 'li', tag));
        }
        out.push(tags);
      }
      if (entry.variables !== undefined) {
        out.push(el(doc, 'pre', JSON.stringify(entry.variables, null, 2), 'variables'));
      }
      return out;
    }
  }

  windowRef.customElements.define(name, DevtoolsOverlay);
  stores.set(name, store);
  definedStores.set(windowRef.customElements, stores);
  return name;
}

/**
 * Defines the overlay and puts one on the page (at the end of the body); returns it, or undefined when `enabled` is
 * false. Calling it again returns the element already there.
 *
 * @example
 * ```ts
 * import { mountDevtoolsOverlay } from '@exponentialcms/devtools';
 *
 * mountDevtoolsOverlay({ store: devtools.store, enabled: process.env.NODE_ENV !== 'production' });
 * ```
 */
export function mountDevtoolsOverlay(options: DevtoolsOverlayOptions): DevtoolsOverlayElement | undefined {
  const name = defineDevtoolsOverlay(options);
  if (!name) {
    return undefined;
  }
  const win = options.window ?? (globalThis as unknown as OverlayWindowLike);
  const doc = win.document;
  const existing = doc.querySelector(name);
  if (existing) {
    return existing as DevtoolsOverlayElement;
  }
  const element = doc.createElement(name) as DevtoolsOverlayElement;
  doc.body.append(element);
  return element;
}

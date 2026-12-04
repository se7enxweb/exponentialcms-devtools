import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseHTML } from 'linkedom';
import {
  createDevtoolsStore,
  defineDevtoolsOverlay,
  mountDevtoolsOverlay,
  parseHotkey,
  type DevtoolsEntryInit,
  type DevtoolsOverlayElement,
  type OverlayWindowLike,
} from '../src/index.js';

function dom() {
  const { window, document } = parseHTML('<!doctype html><html><body></body></html>');
  return { window: window as unknown as OverlayWindowLike, document: document as unknown as Document };
}

const tick = () => new Promise((resolve) => setImmediate(resolve));

function entry(patch: Partial<DevtoolsEntryInit> = {}): DevtoolsEntryInit {
  return {
    startedAt: 0,
    state: 'done',
    method: 'POST',
    endpoint: 'https://www.example.com/api/graphql',
    operationName: 'Page',
    documentHash: '0123456789abcdef',
    persistedId: undefined,
    status: 200,
    durationMs: 12,
    retries: 0,
    cacheTags: ['ez-all', 'c87'],
    schemaHash: '19deb36636de',
    requestId: 'req-1',
    cacheState: 'MISS',
    rateLimit: { limit: 120, remaining: 100, resetSeconds: 30 },
    errorKind: undefined,
    errorCodes: [],
    errorMessage: undefined,
    ...patch,
  };
}

function key(window: OverlayWindowLike, init: Record<string, unknown>): void {
  const event = new (window as unknown as { Event: typeof Event }).Event('keydown');
  Object.assign(event, { altKey: false, shiftKey: false, ctrlKey: false, metaKey: false, key: '', code: '', ...init });
  (window as unknown as EventTarget).dispatchEvent(event);
}

function rootOf(element: Element): ParentNode {
  return (element as HTMLElement).shadowRoot ?? element;
}

test('enabled false defines and mounts nothing', () => {
  const { window, document } = dom();
  const store = createDevtoolsStore();
  assert.equal(defineDevtoolsOverlay({ store, enabled: false, window }), undefined);
  assert.equal(mountDevtoolsOverlay({ store, enabled: false, window }), undefined);
  assert.equal(window.customElements.get('exp-devtools'), undefined);
  assert.equal(document.body.children.length, 0);
  // a value that is merely truthy is not consent
  assert.equal(defineDevtoolsOverlay({ store, enabled: 'yes' as unknown as boolean, window }), undefined);
});

test('the prefix names the element and is checked', () => {
  const { window } = dom();
  const store = createDevtoolsStore();
  assert.equal(defineDevtoolsOverlay({ store, enabled: true, window, prefix: 'my-app' }), 'my-app-devtools');
  assert.ok(window.customElements.get('my-app-devtools'));
  assert.equal(defineDevtoolsOverlay({ store, enabled: true, window, prefix: 'my-app' }), 'my-app-devtools', 'defining twice is harmless');
  assert.throws(() => defineDevtoolsOverlay({ store, enabled: true, window, prefix: 'Bad Prefix' }), TypeError);
  assert.throws(() => defineDevtoolsOverlay({ store, enabled: true, prefix: 'x', window: {} as OverlayWindowLike }), /No custom elements/);
});

test('mounted closed: a button with the count, no server data in the page', async () => {
  const { window, document } = dom();
  const store = createDevtoolsStore();
  store.add(entry({ operationName: '<img src=x onerror=alert(1)>' }));
  const element = mountDevtoolsOverlay({ store, enabled: true, window });
  assert.ok(element);
  assert.equal(mountDevtoolsOverlay({ store, enabled: true, window }), element, 'mounted once');
  assert.equal(document.querySelectorAll('exp-devtools').length, 1);
  const root = rootOf(element);
  const button = root.querySelector('button.toggle');
  assert.equal(button?.textContent, 'Exp 1');
  assert.equal(button?.getAttribute('aria-expanded'), 'false');
  const panel = root.querySelector('section.panel');
  assert.equal(panel?.hasAttribute('hidden'), true);
  assert.equal(panel?.childNodes.length, 0);
  assert.equal(element.open, false);
  assert.equal(element.hasAttribute('open'), false);
  await tick();
});

test('open: the log, tags, schema and errors, all as text', async () => {
  const { window } = dom();
  const store = createDevtoolsStore();
  store.noteSchemaHash('aaaaaaaaaaaaaaaa');
  store.add(entry({ operationName: '<img src=x onerror=alert(1)>', cacheTags: ['ez-all', '<b>c1</b>'] }));
  store.add(entry({ operationName: undefined, state: 'error', status: 200, errorKind: 'graphql', errorCodes: ['FORBIDDEN'], errorMessage: '<script>x</script>' }));
  store.noteSchemaHash('bbbbbbbbbbbbbbbb');
  const element = mountDevtoolsOverlay({ store, enabled: true, window }) as DevtoolsOverlayElement;
  element.toggle();
  const root = rootOf(element);
  assert.equal(element.open, true);
  assert.equal(root.querySelector('button.toggle')?.getAttribute('aria-expanded'), 'true');
  assert.equal(root.querySelector('section.panel')?.hasAttribute('hidden'), false);
  assert.equal(root.querySelector('.schema')?.textContent, 'schema bbbbbbbbbbbb');
  const rows = [...root.querySelectorAll('table.log tbody tr')];
  assert.equal(rows.length, 2);
  assert.equal(rows[0]?.getAttribute('data-id'), '2', 'newest first');
  assert.equal(rows[0]?.getAttribute('class'), 'error');
  assert.match(rows[0]?.textContent ?? '', /#0123456789abcdef/);
  assert.match(rows[0]?.textContent ?? '', /FORBIDDEN/);
  assert.match(rows[1]?.textContent ?? '', /<img src=x onerror=alert\(1\)>/);
  assert.equal(root.querySelector('img'), null, 'markup from the server stays text');
  assert.equal(root.querySelector('script'), null);
  assert.equal(root.querySelector('b'), null);
  assert.match(root.querySelector('ul.events')?.textContent ?? '', /schema changed from aaaaaaaaaaaaaaaa to bbbbbbbbbbbbbbbb/);
  assert.match(root.querySelector('ul.top-tags')?.textContent ?? '', /ez-all 2/);
  assert.match(root.querySelector('ul.error-codes')?.textContent ?? '', /FORBIDDEN 1/);
  assert.equal(root.querySelector('button.toggle')?.textContent, 'Exp 2 / 1 err');

  element.select(2);
  assert.match(root.querySelector('ul.detail')?.textContent ?? '', /<script>x<\/script>/);
  assert.equal(root.querySelector('script'), null);
  assert.match(root.querySelector('ul.detail')?.textContent ?? '', /rate limit: 100\/120, reset 30s/);
  assert.equal(root.querySelector('tr[data-id="2"]')?.getAttribute('aria-selected'), 'true');
});

test('the log follows the store; Clear empties it', async () => {
  const { window } = dom();
  const store = createDevtoolsStore();
  const element = mountDevtoolsOverlay({ store, enabled: true, window, rows: 2 }) as DevtoolsOverlayElement;
  element.open = true;
  const root = rootOf(element);
  for (let i = 0; i < 3; i++) {
    store.add(entry({ operationName: `Op${i}` }));
  }
  await tick();
  assert.equal(root.querySelectorAll('table.log tbody tr').length, 2, 'rows limits the log');
  assert.equal(root.querySelector('button.toggle')?.textContent, 'Exp 3');
  (root.querySelector('button.clear') as HTMLElement).click();
  await tick();
  assert.equal(store.snapshot().entries.length, 0);
  assert.equal(root.querySelectorAll('table.log tbody tr').length, 0);
});

test('clicking a row shows its detail with variables; clicking again hides it', async () => {
  const { window } = dom();
  const store = createDevtoolsStore();
  store.add(entry({ variables: { id: 2, password: '[redacted]' } }));
  const element = mountDevtoolsOverlay({ store, enabled: true, window }) as DevtoolsOverlayElement;
  element.toggle(true);
  const root = rootOf(element);
  (root.querySelector('tr[data-id="1"]') as HTMLElement).click();
  assert.match(root.querySelector('pre.variables')?.textContent ?? '', /"password": "\[redacted\]"/);
  assert.match(root.querySelector('ul.tags:not(.top-tags)')?.textContent ?? '', /c87/);
  (root.querySelector('tr[data-id="1"]') as HTMLElement).click();
  assert.equal(root.querySelector('pre.variables'), null);
});

test('the hotkey toggles, Escape closes, Close closes; a removed element stops listening', async () => {
  const { window } = dom();
  const store = createDevtoolsStore();
  const element = mountDevtoolsOverlay({ store, enabled: true, window, hotkey: 'Ctrl+Shift+D' }) as DevtoolsOverlayElement;
  key(window, { ctrlKey: true, shiftKey: true, code: 'KeyD', key: 'D' });
  assert.equal(element.open, true);
  key(window, { key: 'Escape' });
  assert.equal(element.open, false);
  key(window, { ctrlKey: true, code: 'KeyD', key: 'd' });
  assert.equal(element.open, false, 'without every modifier nothing happens');
  (rootOf(element).querySelector('button.toggle') as HTMLElement).click();
  assert.equal(element.open, true);
  (rootOf(element).querySelector('button.close') as HTMLElement).click();
  assert.equal(element.open, false);
  element.remove();
  key(window, { ctrlKey: true, shiftKey: true, code: 'KeyD', key: 'D' });
  assert.equal(element.open, false, 'no listener after removal');
  store.add(entry());
  await tick();
  assert.equal(rootOf(element).querySelector('button.toggle')?.textContent, 'Exp 0', 'no rendering after removal');
});

test('parseHotkey', () => {
  assert.deepEqual(parseHotkey('Alt+Shift+E'), { alt: true, shift: true, ctrl: false, meta: false, key: 'e' });
  assert.deepEqual(parseHotkey('cmd + 1'), { alt: false, shift: false, ctrl: false, meta: true, key: '1' });
  assert.equal(parseHotkey('F12').key, 'f12');
  assert.throws(() => parseHotkey('Alt+'), TypeError);
  assert.throws(() => parseHotkey('Hyper+E'), /unknown modifier/);
  assert.throws(() => parseHotkey('Alt+Enter'), TypeError);
});

test('defining again with the same store is a no-op; with another store, or over a foreign element, it throws', () => {
  const { window } = dom();
  const store = createDevtoolsStore();
  assert.equal(defineDevtoolsOverlay({ store, enabled: true, window }), 'exp-devtools');
  assert.equal(defineDevtoolsOverlay({ store, enabled: true, window }), 'exp-devtools');
  assert.throws(() => defineDevtoolsOverlay({ store: createDevtoolsStore(), enabled: true, window }), /for another store/);
  assert.throws(() => mountDevtoolsOverlay({ store: createDevtoolsStore(), enabled: true, window }), /for another store/);
  window.customElements.define('other-devtools', class extends window.HTMLElement {});
  assert.throws(() => defineDevtoolsOverlay({ store, enabled: true, window, prefix: 'other' }), /by other code/);
});

test('the overlay CSS lives in its shadow root: the host page gets no style element', () => {
  const { window, document } = dom();
  const element = mountDevtoolsOverlay({ store: createDevtoolsStore(), enabled: true, window }) as DevtoolsOverlayElement;
  assert.ok(element.shadowRoot, 'a shadow root');
  assert.equal(document.querySelectorAll('style').length, 0, 'nothing in the light DOM');
  assert.match(element.shadowRoot?.querySelector('style')?.textContent ?? '', /:host \{ all: initial; \}/);
});

test('without shadow DOM every selector is scoped to the element', () => {
  const { window, document } = dom();
  const proto = window.HTMLElement.prototype as unknown as { attachShadow?: unknown };
  const own = Object.getOwnPropertyDescriptor(proto, 'attachShadow');
  Object.defineProperty(proto, 'attachShadow', { value: undefined, configurable: true, writable: true });
  try {
    const element = mountDevtoolsOverlay({ store: createDevtoolsStore(), enabled: true, window, prefix: 'scoped' }) as DevtoolsOverlayElement;
    assert.equal(element.shadowRoot ?? null, null);
    const css = element.querySelector('style')?.textContent ?? '';
    assert.ok(css.length > 0);
    const selectors = css
      .replace(/@media[^{]*\{/g, '')
      .split('}')
      .map((block) => block.split('{')[0]?.trim() ?? '')
      .filter((s) => s !== '');
    assert.ok(selectors.length > 10);
    for (const list of selectors) {
      for (const selector of list.split(',')) {
        assert.match(selector.trim(), /^scoped-devtools(\s|$)/, selector);
      }
    }
    assert.equal(document.body.querySelector('scoped-devtools .panel') !== null, true);
  } finally {
    if (own) {
      Object.defineProperty(proto, 'attachShadow', own);
    } else {
      delete proto.attachShadow;
    }
  }
});

test('the Components view: per component its requests, tags, schema, last request id and errors, as text', async () => {
  const { window } = dom();
  const store = createDevtoolsStore();
  store.add(entry({ component: 'ArticleList', label: 'news', cacheTags: ['ez-all', 'c87'], requestId: 'req-1' }));
  store.add(entry({ component: '<img src=x onerror=alert(1)>', cacheTags: ['p2'], requestId: 'req-2' }));
  store.add(entry({ component: 'ArticleList', cacheTags: ['c88'], schemaHash: 'ffffffffffff', requestId: 'req-3' }));
  store.add(entry({ component: 'ArticleList', state: 'error', requestId: undefined, errorKind: 'graphql', errorCodes: ['FORBIDDEN'], errorMessage: '<script>x</script>' }));
  store.add(entry({ requestId: 'req-5' }));
  const element = mountDevtoolsOverlay({ store, enabled: true, window }) as DevtoolsOverlayElement;
  element.toggle(true);
  const root = rootOf(element);
  assert.equal(element.view, 'requests');
  assert.match(root.querySelector('tr[data-id="1"]')?.textContent ?? '', /ArticleList/, 'the log names the component');
  (root.querySelector('button.view-components') as HTMLElement).click();
  assert.equal(element.view, 'components');
  assert.equal(root.querySelector('button.view-components')?.getAttribute('aria-pressed'), 'true');
  assert.equal(root.querySelector('table.log'), null, 'the log is not shown');
  const sections = [...root.querySelectorAll('section.component')];
  assert.deepEqual(sections.map((s) => s.querySelector('h3')?.textContent), ['ArticleList', '<img src=x onerror=alert(1)>', '(no component)']);
  const list = sections[0];
  assert.equal(list?.getAttribute('class'), 'component error');
  assert.equal(list?.getAttribute('data-component'), 'ArticleList');
  const facts = list?.querySelector('ul.component-facts')?.textContent ?? '';
  assert.match(facts, /requests: 3 requests, 1 errors/);
  assert.match(facts, /schema: 19deb36636de, ffffffffffff/);
  assert.match(facts, /last request id: req-3/);
  assert.match(facts, /labels: news/);
  assert.match(facts, /errors: FORBIDDEN 1/);
  assert.match(facts, /last error: <script>x<\/script>/);
  assert.deepEqual([...(list?.querySelectorAll('ul.component-tags li') ?? [])].map((li) => li.textContent), ['ez-all', 'c87', 'c88']);
  assert.equal(root.querySelector('img'), null, 'markup stays text');
  assert.equal(root.querySelector('script'), null);

  // the store's changes reach the view
  store.add(entry({ component: 'Menu', requestId: 'req-9' }));
  await tick();
  assert.equal(root.querySelector('section.component h3')?.textContent, 'Menu');

  // a request link opens its detail in the log
  (root.querySelector('section.component[data-component="ArticleList"] button[data-id="3"]') as HTMLElement).click();
  assert.equal(element.view, 'requests');
  assert.equal(root.querySelector('tr[data-id="3"]')?.getAttribute('aria-selected'), 'true');
  assert.match(root.querySelector('ul.detail')?.textContent ?? '', /component: ArticleList/);
});

test('the Components view says how to name components when none is named', () => {
  const { window } = dom();
  const store = createDevtoolsStore();
  const element = mountDevtoolsOverlay({ store, enabled: true, window }) as DevtoolsOverlayElement;
  element.toggle(true);
  element.view = 'components';
  const root = rootOf(element);
  assert.match(root.querySelector('section.panel')?.textContent ?? '', /No requests yet/);
  store.add(entry());
  element.view = 'components';
  assert.match(root.querySelector('section.panel')?.textContent ?? '', /devtoolsLabel/);
  element.view = 'bogus' as 'requests';
  assert.equal(element.view, 'requests');
});

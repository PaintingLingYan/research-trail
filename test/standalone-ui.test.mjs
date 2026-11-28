import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createBrowserEngine, STATIC_STATE_KEY } from '../public/browser-engine.js';

test('the standalone UI syncs other tabs while preserving editors and offers a manual import fallback', async t => {
  const values = new Map();
  const storage = { getItem: key => values.get(key) ?? null, setItem: (key, value) => values.set(key, value) };
  const { browserApi: otherTab } = createBrowserEngine(storage);
  const state = await otherTab('state');
  const projectId = state.activeProjectId;
  const note = body => ({ projectId, variantId: 'base', type: 'observation', body, snapshotIds: [] });
  const app = { innerHTML: '', querySelectorAll: () => [] };
  const modal = { innerHTML: '', querySelector: () => null, get children() { return this.innerHTML ? [{}] : []; } };
  const listeners = new Map(), windowListeners = new Map(), scrolls = [];
  const dropzone = { addEventListener() {} };
  const location = { hash: '#notes' };
  const document = { body: { classList: { add() {}, remove() {} } }, createElement: () => ({ remove() {} }),
    querySelector: key => ({ '#app': app, '#modal-root': modal, '#dropzone': dropzone, '#toast-root': { append() {} } })[key],
    querySelectorAll: () => [], addEventListener: (key, fn) => listeners.set(key, fn) };
  const window = { __RESEARCH_TRAIL_STATIC__: true, location, scrollY: 125, scrollTo: (...args) => scrolls.push(args),
    matchMedia: () => ({ matches: false }), addEventListener: (key, fn) => windowListeners.set(key, fn) };
  const bindings = { document, window, location, localStorage: storage, FormData: class {
    constructor(form) { this.fields = form.fields; }
    get(key) { return this.fields[key]; }
    getAll(key) { return this.fields[key] || []; }
  } };
  const before = Object.fromEntries(Object.keys(bindings).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, bindings);
  t.after(() => {
    for (const [key, desc] of Object.entries(before)) {
      if (desc) Object.defineProperty(globalThis, key, desc);
      else delete globalThis[key];
    }
  });
  t.mock.method(globalThis, 'setInterval', () => {});
  t.mock.method(globalThis, 'setTimeout', () => {});
  t.mock.method(globalThis, 'fetch', () => assert.fail('standalone mode must not make network requests'));
  await import('../public/app.js');
  const changed = (key = STATIC_STATE_KEY) => windowListeners.get('storage')({ key, storageArea: storage });
  const click = action => listeners.get('click')({
    target: { closest: () => ({ dataset: { action } }) }, preventDefault() {},
  });
  const settled = () => new Promise(resolve => setImmediate(resolve));

  await otherTab('notes', note('同步闲置窗口'));
  await changed('unrelated-key');
  assert.doesNotMatch(app.innerHTML, /同步闲置窗口/);
  await changed();
  assert.match(app.innerHTML, /同步闲置窗口/);
  assert.deepEqual(scrolls.at(-1), [0, 125]);

  await click('add-note');
  const editor = modal.innerHTML;
  assert.match(editor, /id="note-form"/);
  await otherTab('notes', note('关闭编辑后显示'));
  await changed();
  assert.equal(modal.innerHTML, editor);
  assert.doesNotMatch(app.innerHTML, /关闭编辑后显示/);
  await click('close');
  await settled();
  assert.match(app.innerHTML, /关闭编辑后显示/);

  await click('add-note');
  await otherTab('notes', note('另一标签页在编辑期间保存'));
  await changed();
  assert.doesNotMatch(app.innerHTML, /另一标签页在编辑期间保存/);
  await listeners.get('submit')({ preventDefault() {}, target: { id: 'note-form', querySelector: () => ({}),
    dataset: {}, fields: { ...note('本标签页提交'), snapshot: [] } } });
  await settled();
  assert.match(app.innerHTML, /另一标签页在编辑期间保存/);
  assert.match(app.innerHTML, /本标签页提交/);

  await click('import');
  assert.match(modal.innerHTML, /<strong>自动识别<span class="badge neutral">需本机助手<\/span><\/strong>/);
  await click('auto-import');
  assert.match(modal.innerHTML, /自动识别需连接本机助手/);
  assert.match(modal.innerHTML, /data-action="manual-import">改用手动导入/);
  await click('manual-import');
  assert.match(modal.innerHTML, /id="import-file"/);
});

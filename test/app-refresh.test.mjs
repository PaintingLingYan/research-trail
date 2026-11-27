import './test-env.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { createBrowserEngine } from '../public/browser-engine.js';

const bridgeKey = 'research-trail:companion:v1';
const reply = (data, status = 200) => ({ status, ok: status < 400, json: async () => structuredClone(data) });

function mockApp(t, { staticMode = false, bridge, hash = '#notes', fetch }) {
  const app = { innerHTML: '', querySelectorAll: () => [] };
  const modal = { innerHTML: '', children: [], querySelector: () => null };
  const sync = { innerHTML: '', hidden: true, replaceChildren(text) { this.innerHTML = text; } };
  const events = new Map(), windowEvents = new Map(), timers = [], scrolls = [], storage = new Map();
  const location = { hash, origin: 'https://demo.example.site' };
  const document = {
    activeElement: null, editor: null, body: { classList: { add() {}, remove() {} } },
    createTextNode: text => text,
    querySelector: selector => ({ '#app': app, '#modal-root': modal, '#sync-status': sync, '#repro-form': document.editor })[selector] || null,
    querySelectorAll: () => [], addEventListener: (name, fn) => events.set(name, fn),
  };
  const window = {
    __RESEARCH_TRAIL_STATIC__: staticMode, location, scrollY: 86, scrollTo: (...args) => scrolls.push(args),
    matchMedia: () => ({ matches: false }), addEventListener: (name, fn) => windowEvents.set(name, fn),
  };
  if (bridge) storage.set(bridgeKey, JSON.stringify(bridge));
  const localStorage = { getItem: key => storage.get(key) || null, setItem: (key, value) => storage.set(key, value) };
  const bindings = { document, window, location, localStorage };
  const before = Object.fromEntries(Object.keys(bindings).map(key => [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  Object.assign(globalThis, bindings);
  t.after(() => {
    for (const [key, descriptor] of Object.entries(before)) {
      if (descriptor) Object.defineProperty(globalThis, key, descriptor);
      else delete globalThis[key];
    }
  });
  t.mock.method(globalThis, 'fetch', fetch);
  t.mock.method(globalThis, 'setInterval', (poll, ms) => timers.push({ poll, ms }));
  const click = (action, fields = {}) => events.get('click')({
    target: { closest: () => ({ dataset: { action, ...fields } }) }, preventDefault() {},
  });
  const go = async page => { location.hash = '#' + page; await windowEvents.get('hashchange')(); };
  return { app, modal, sync, document, timers, scrolls, click, go, storage };
}

test('a paired page waits for the local engine and reconnects without mixing in demo data', async t => {
  const { browserApi } = createBrowserEngine();
  const state = await browserApi('state');
  const project = state.projects[0];
  project.name = '本机重连回归课题';
  const bridge = { enabled: true, url: 'http://127.0.0.1:4317', token: 'a'.repeat(64) };
  let mode = 'offline';
  const calls = [];
  const view = mockApp(t, { staticMode: true, bridge, hash: '#projects', fetch: async (url, options) => {
    const { pathname } = new URL(url);
    calls.push(pathname);
    assert.equal(options.headers['X-Research-Trail-Token'], bridge.token);
    if (mode === 'offline') throw new TypeError('connection refused');
    if (typeof mode === 'number') return reply({ error: 'denied' }, mode);
    if (pathname === '/api/state') return reply(state);
    if (pathname === '/api/monitor/aliases') return reply(['fixture-gpu']);
    return reply({ revision: state.revision, subtasks: [], monitor: { sources: {} } });
  } });
  await import('../public/app.js?bridge-retry');
  assert.match(view.app.innerHTML, /本地助手暂时离线，正在自动重连/);
  assert.match(view.app.innerHTML, /仍处于本机模式/);
  assert.match(view.app.innerHTML, /立即重试/);
  assert.match(view.app.innerHTML, /临时切回在线演示/);
  assert.doesNotMatch(view.app.innerHTML, /project-gallery-card/);
  assert.deepEqual(JSON.parse(view.storage.get(bridgeKey)), bridge);
  assert.equal(view.timers.length, 1);
  const [{ poll, ms }] = view.timers;
  assert.equal(ms, 5000);
  await view.click('companion-retry');
  assert.equal(calls.length, 2);
  mode = 'ready';
  await poll();
  assert.deepEqual(calls.slice(2), ['/api/state', '/api/workspace', '/api/monitor/aliases']);
  assert.match(view.app.innerHTML, /本机重连回归课题/);
  assert.match(view.app.innerHTML, /aria-label="已连本地助手" title="已连本地助手"/);
  assert.match(view.app.innerHTML, /class="engine-label-short">已连本地</);
  assert.ok(view.sync.hidden);
  mode = 401;
  await poll();
  assert.match(view.sync.innerHTML, /请重新配对/);
  assert.match(view.sync.innerHTML, /打开连接设置/);
  assert.doesNotMatch(view.sync.innerHTML, /立即重试/);
  const previous = calls.length;
  await poll();
  assert.equal(calls.length, previous);
  await view.click('companion-settings');
  assert.match(view.modal.innerHTML, /重新配对本地助手/);
  assert.match(view.modal.innerHTML, /id="companion-connect-form"/);
  assert.deepEqual(JSON.parse(view.storage.get(bridgeKey)), bridge);
  await view.click('companion-disconnect');
  assert.doesNotMatch(view.app.innerHTML, /本机重连回归课题/);
  assert.equal(JSON.parse(view.storage.get(bridgeKey)).enabled, false);
});

test('a readable 403 at boot offers pairing settings and keeps the saved mode', async t => {
  const bridge = { enabled: true, url: 'http://localhost:4317', token: 'b'.repeat(64) };
  const view = mockApp(t, { staticMode: true, bridge, fetch: async () => reply({ error: 'denied' }, 403) });
  await import('../public/app.js?bridge-refused');
  assert.match(view.app.innerHTML, /请重新配对/);
  assert.match(view.app.innerHTML, /切回在线演示/);
  assert.deepEqual(JSON.parse(view.storage.get(bridgeKey)), bridge);
});

test('workspace revisions refresh notes and projects only when the view and writes are idle', async t => {
  const { browserApi } = createBrowserEngine();
  const state = await browserApi('state');
  state.revision = 10;
  const project = state.projects[0];
  let stateReads = 0, releaseWrite;
  const view = mockApp(t, { fetch: async (url, options) => {
    if (options.method === 'POST') return new Promise(resolve => { releaseWrite = () => resolve(reply(state)); });
    if (url === '/api/state') { stateReads++; return reply(state); }
    if (url === '/api/monitor/aliases') return reply([]);
    return reply({ revision: state.revision, subtasks: [], monitor: { sources: {} } });
  } });
  await import('../public/app.js?workspace-sync');
  const [{ poll }] = view.timers;
  assert.equal(stateReads, 1);
  state.revision++;
  state.notes.push({ id: 'shared-note', projectId: project.id, variantId: 'base',
    type: 'observation', body: '另一窗口新增的笔记', snapshotIds: [], createdAt: '2026-11-27T00:00:00Z' });
  for (const tagName of ['INPUT', 'TEXTAREA', 'SELECT']) {
    view.document.activeElement = { tagName };
    await poll();
    assert.equal(stateReads, 1);
  }
  view.document.activeElement = null;
  view.modal.children = [{}];
  await poll();
  assert.equal(stateReads, 1);
  view.modal.children = [];
  view.document.editor = {};
  await poll();
  assert.equal(stateReads, 1);
  view.document.editor = null;
  const writing = view.click('switch-project', { id: project.id });
  await poll();
  assert.equal(stateReads, 1);
  releaseWrite();
  await writing;
  await view.go('notes');
  state.revision++;
  state.notes.at(-1).body = '另一窗口修订了笔记';
  await poll();
  assert.equal(stateReads, 2);
  assert.match(view.app.innerHTML, /另一窗口修订了笔记/);
  assert.deepEqual(view.scrolls.at(-1), [0, 86]);
  await view.go('projects');
  state.revision++;
  project.name = '另一窗口重命名项目';
  await poll();
  assert.match(view.app.innerHTML, /另一窗口重命名项目/);
});

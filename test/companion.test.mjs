import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { normalizeOrigin, loadCompanionConfig, saveCompanionOrigins, rotateCompanionToken, isAllowedCompanionOrigin, validateCompanionToken } from '../lib/companion.mjs';
import { createBrowserEngine, STATIC_STATE_KEY } from '../public/browser-engine.js';
import { targetOutcome } from '../public/reproduction-domain.js';
import { completionKey, experimentEntryKey, taskProgress } from '../public/monitor-domain.js';
import { buildSite, assertSitePrivacy } from '../scripts/build-site.mjs';

async function temp(t) {
  const base = path.resolve(tmpdir()), prefix = 'research-companion-test-';
  const dir = await mkdtemp(path.join(base, prefix));
  t.after(async () => {
    if (path.dirname(dir) === base && path.basename(dir).startsWith(prefix)) await rm(dir, { recursive: true });
  });
  return dir;
}

test('companion normalizes exact origins and persists trust and rotating tokens separately from state', async t => {
  const dir = await temp(t);
  assert.equal(normalizeOrigin(' HTTPS://EXAMPLE.SITE:443/ '), 'https://example.site');
  assert.equal(normalizeOrigin('http://localhost:5173'), 'http://localhost:5173');
  assert.equal(normalizeOrigin('http://127.0.0.1:8021/'), 'http://127.0.0.1:8021');
  for (const value of ['*', 'null', 'https://x.site/a', 'https://x.site/?x=1', 'https://x.site/#x',
    'https://a@x.site', 'https://x.site/../', 'http://x.site:8000', 'http://localhost', 'ftp://x.site']) {
    assert.equal(normalizeOrigin(value), null, value);
  }
  const [initial, parallel] = await Promise.all([loadCompanionConfig(dir), loadCompanionConfig(dir)]);
  assert.equal(initial.token, parallel.token);
  assert.match(initial.token, /^[a-f0-9]{64}$/);
  await saveCompanionOrigins(dir, { action: 'add', origin: 'https://EXAMPLE.site' });
  const saved = await loadCompanionConfig(dir);
  assert.deepEqual(saved.allowedOrigins, ['https://example.site']);
  assert.equal(isAllowedCompanionOrigin({ ...saved, envOrigins: ['https://env.site'] }, 'https://env.site'), true);
  assert.equal(isAllowedCompanionOrigin(saved, 'https://example.site.evil.example'), false);
  assert.equal(validateCompanionToken(saved, saved.token), true);
  const rotated = await rotateCompanionToken(dir);
  assert.equal(validateCompanionToken(rotated, initial.token), false);
  assert.equal(validateCompanionToken(rotated, ['not a token']), false);
  await saveCompanionOrigins(dir, { action: 'remove', origin: 'https://example.site' });
  assert.deepEqual((await loadCompanionConfig(dir)).allowedOrigins, []);
  await saveCompanionOrigins(dir, { action: 'add', origin: 'http://localhost:80' });
  assert.equal(isAllowedCompanionOrigin(await loadCompanionConfig(dir), 'http://localhost'), true);
  await saveCompanionOrigins(dir, { action: 'remove', origin: 'http://localhost' });
  assert.deepEqual((await loadCompanionConfig(dir)).allowedOrigins, []);
  assert.deepEqual(await readdir(dir), ['companion.json']);
});

test('server handler enforces allowlist, PNA preflight, token checks, and local-only management', async t => {
  const dir = await temp(t);
  const before = process.env.RESEARCH_DATA_DIR, beforeOrigins = process.env.RESEARCH_COMPANION_ORIGINS;
  process.env.RESEARCH_DATA_DIR = dir;
  process.env.RESEARCH_COMPANION_ORIGINS = ' https://env.example , *, http://other.example ';
  const { createServer } = await import('../server.mjs');
  if (before === undefined) delete process.env.RESEARCH_DATA_DIR; else process.env.RESEARCH_DATA_DIR = before;
  t.after(() => { if (beforeOrigins === undefined) delete process.env.RESEARCH_COMPANION_ORIGINS; else process.env.RESEARCH_COMPANION_ORIGINS = beforeOrigins; });
  const server = await createServer({ disableMonitor: true });
  t.after(() => server.emit('close'));
  assert.equal(server.listening, false);
  const handler = server.listeners('request')[0];
  const call = async (url, { method = 'GET', body, headers = {} } = {}) => {
    const request = Object.assign(Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]),
      { url, method, headers: { host: '127.0.0.1:4317', ...headers } });
    const response = {
      headers: {}, setHeader(key, value) { this.headers[key.toLowerCase()] = value; },
      writeHead(status, headers) { this.status = status; this.headersSent = true; if (headers) for (const [k,v] of Object.entries(headers)) this.setHeader(k,v); },
      end(output) { this.body = output ? JSON.parse(output) : undefined; },
    };
    await handler(request, response);
    return response;
  };
  const page = 'https://trail.example.site';
  const denied = await call('/api/health', { headers: { origin: page } });
  assert.equal(denied.status, 403);
  assert.ok(!('access-control-allow-origin' in denied.headers));
  const stateBytes = await readFile(path.join(dir, 'state.json'), 'utf8');
  const config = await call('/api/companion');
  assert.deepEqual(config.body.envOrigins, ['https://env.example']);
  assert.equal((await call('/api/health', { headers: { origin: 'https://env.example' } })).status, 200);
  const token = config.body.token;
  assert.equal((await call('/api/companion/origins', { method: 'POST', body: { action: 'add', origin: page } })).status, 200);
  assert.equal(await readFile(path.join(dir, 'state.json'), 'utf8'), stateBytes);
  const preflight = await call('/api/state', { method: 'OPTIONS', headers: { origin: page, 'access-control-request-private-network': 'true' } });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.body, undefined);
  assert.equal(preflight.headers['access-control-allow-origin'], page);
  assert.equal(preflight.headers['access-control-allow-private-network'], 'true');
  assert.equal(preflight.headers.vary, 'Origin, Access-Control-Request-Private-Network');
  assert.equal(preflight.headers['access-control-allow-methods'], 'GET, POST, OPTIONS');
  assert.match(preflight.headers['access-control-allow-headers'], /X-Research-Trail-Token/);
  const authorized = { origin: page, 'x-research-trail-token': token };
  assert.equal((await call('/api/companion', { headers: authorized })).status, 403);
  assert.equal((await call('/api/companion/rotate', { method: 'OPTIONS', headers: authorized })).status, 403);
  assert.equal((await call('/api/state', {headers:{origin:page}})).status, 401);
  assert.deepEqual((await call('/api/health', { headers: { origin: page } })).body,
    { application: 'research-trail', version: '0.1.2', companion: true, authenticated: false });
  assert.equal((await call('/api/health', { headers: authorized })).body.authenticated, true);
  const local = await call('/api/state', {headers:{origin:'http://127.0.0.1:4317'}});
  assert.equal(local.status, 200);
  assert.equal((await call('/api/state', { headers: authorized })).status, 200);
  const saved = await call('/api/reproductions/save', { method:'POST', body:{ projectId:local.body.activeProjectId, title:'Bridge demo' }, headers:authorized });
  assert.equal(saved.status, 200);
  assert.equal((await call('/api/state', {headers:authorized})).body.projects[0].reproductions[0].title, 'Bridge demo');
  const rotated = await call('/api/companion/rotate', { method: 'POST', body: {} });
  assert.notEqual(rotated.body.token, token);
  assert.equal((await call('/api/state', {headers:authorized})).status, 401);
});

test('browser engine can edit demo and imported records, persist them, and reset independently', async () => {
  const values = new Map();
  const storage = { getItem: key => values.get(key), setItem: (key,value) => values.set(key,value) };
  const { browserApi: api, resetDemoState } = createBrowserEngine(storage);
  const state = await api('state');
  const project = state.projects[0], projectId = project.id, paper = project.reproductions[0];
  assert.equal(project.variants.length, 6);
  assert.equal(paper.checks.length, 7);
  assert.deepEqual(new Set(paper.targets.map(target => targetOutcome(project, paper, target).status)), new Set(['good','bad','work','pending']));
  assert.ok(paper.targets.some(target => target.measuredSource === '多中心汇总示例'));
  const created = await api('reproductions/save', { projectId, title: '本地浏览器论文' });
  const reproductionId = created.reproductionId;
  const check = await api('reproductions/check', { projectId, reproductionId, name: '测试核对', group: '数据与划分' });
  await api('reproductions/check', { projectId, reproductionId, id: check.itemId, status: 'good' });
  const templated = await api('reproductions/apply-template', { projectId, reproductionId, template:'llm' });
  assert.equal(templated.added, 6);
  const target = await api('reproductions/target', { projectId, reproductionId, name:'Table 1', metric:'auc', paperValue:.81, measuredValue:.8 });
  assert.ok(target.itemId);
  await api('reproductions/save', { projectId, reproductionId, title:'已更新论文' });
  await api('notes', { projectId, variantId:'base', body:'访客笔记' });
  const task = await api('subtasks', { projectId, type:'experiment', title:'测试', runIds:project.runs.slice(0,1).map(run=>run.id) });
  const taskId = task.task.id;
  const row = taskProgress(task.task, {}, project.runs).completed[0];
  assert.ok(row);
  const marked = await api('subtasks/read', { projectId, id:taskId, keys:[completionKey(row)] });
  assert.ok(marked.projects[0].subtasks.find(item=>item.id===taskId).readCompletions.includes(completionKey(row)));
  await api('subtasks/experiments/delete', {projectId,id:taskId,key:experimentEntryKey(row)});
  await api('subtasks/delete',{projectId,id:taskId});
  const bundle = await api('template');
  bundle.project.name = '访客合成导入';
  const imported = await api('import', bundle);
  assert.ok(imported.state.projects.some(p=>p.name==='访客合成导入'));
  assert.ok(values.has(STATIC_STATE_KEY));
  const second = createBrowserEngine(storage);
  const restored = await second.browserApi('state');
  assert.ok(restored.notes.some(note=>note.body==='访客笔记'));
  assert.equal(restored.projects[0].reproductions[1].title, '已更新论文');
  assert.equal(restored.projects[0].reproductions[1].checks[0].status, 'good');
  await assert.rejects(api('import', {schemaVersion:3}), /格式/);
  assert.deepEqual(await api('monitor/sources'), []);
  await assert.rejects(api('discovery'), /需连接本地助手/);
  const reset = resetDemoState();
  assert.equal(reset.projects.length, 1);
  assert.equal(reset.projects[0].reproductions.length, 1);
});

test('build uses relative external scripts and privacy scanner rejects aliases and project paths', async t => {
  const dir = await temp(t);
  const out = path.join(dir, 'dist');
  assert.equal(await buildSite(out), out);
  const html = await readFile(path.join(out, 'index.html'), 'utf8');
  assert.match(html, /href="\.\/styles\.css"/);
  assert.match(html, /href="\.\/favicon\.svg"/);
  assert.match(html, /src="\.\/site-mode\.js"[^>]*><\/script>[\s\S]*src="\.\/app\.js"/);
  assert.equal((await readFile(path.join(out, 'site-mode.js'), 'utf8')).trim(), 'window.__RESEARCH_TRAIL_STATIC__ = true;');
  assert.equal((await readFile(path.join(out, 'local-monitor-aliases.js'), 'utf8')).trim(), 'export const localAliases = [];');
  await assertSitePrivacy(out);
  await writeFile(path.join(out, 'leak.js'), '// /srv/codex-work/test');
  await assert.rejects(assertSitePrivacy(out), /隐私校验失败/);
  await buildSite(out);
  assert.ok(!(await readdir(out)).includes('leak.js'));
});

test('static front end boots without fetch and keeps bridge and demo data separate across mode switches', async t => {
  const storageValues = new Map();
  const localStorage = { getItem: key => storageValues.get(key) || null, setItem: (key,value) => storageValues.set(key,value) };
  const { browserApi: fixture } = createBrowserEngine();
  const remote = await fixture('state');
  remote.projects[0].name = '配对测试专用项目';
  const app = { innerHTML: '', querySelectorAll: () => [] };
  const modal = { innerHTML: '', querySelector: () => null, children: [] };
  const sync = { hidden: true, innerHTML: '' };
  const toast = { append() {} };
  const events = new Map();
  const location = { hash: '#projects', origin: 'https://demo.example.site' };
  const window = { __RESEARCH_TRAIL_STATIC__: true, location, scrollY: 0, scrollTo() {}, matchMedia: () => ({matches:false}), addEventListener() {} };
  const document = { body: { classList: { add(){}, remove(){} } }, createElement: () => ({}),
    querySelector: selector => ({ '#app':app, '#modal-root':modal, '#sync-status':sync, '#toast-root':toast })[selector] || null,
    querySelectorAll: () => [], addEventListener: (type, fn) => events.set(type, fn) };
  const added = {document,window,location,localStorage};
  Object.assign(globalThis, added);
  t.after(() => { for (const property of Object.keys(added)) delete globalThis[property]; });
  t.mock.method(globalThis, 'setInterval', () => {});
  t.mock.method(globalThis, 'setTimeout', () => {});
  const NativeFormData = globalThis.FormData;
  globalThis.FormData = class { constructor(form){this.fields=form.fields;} get(key){return this.fields[key];} };
  t.after(() => { globalThis.FormData = NativeFormData; });
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    calls.push([url,options]);
    const route = new URL(url).pathname;
    return { ok: true, json: async () => route === '/api/health' ? { application:'research-trail', companion:true, authenticated:true } :
      route === '/api/state' ? remote : route === '/api/monitor/aliases' ? [] : { monitor: { sources:{} } } };
  });
  await import('../public/app.js');
  assert.equal(calls.length, 0);
  assert.match(app.innerHTML, /在线演示 · 连接本地助手/);
  const click = action => events.get('click')({target:{closest:()=>({dataset:{action}})},preventDefault(){}});
  click('companion-settings');
  assert.match(modal.innerHTML, /测试并连接/);
  const submitButton = {};
  await events.get('submit')({preventDefault(){},target:{id:'companion-connect-form',isConnected:true,
    fields:{url:'http://127.0.0.1:4317',token:'a'.repeat(64)},querySelector:()=>submitButton}});
  assert.deepEqual(calls.slice(0,2).map(([url])=>new URL(url).pathname), ['/api/health','/api/state']);
  assert.ok(calls.every(([, options])=>options.headers['X-Research-Trail-Token'] === 'a'.repeat(64) &&
    options.redirect === 'error' && options.credentials === 'omit'));
  assert.match(app.innerHTML, /配对测试专用项目/);
  assert.match(app.innerHTML, /已连本地助手/);
  assert.ok(![...storageValues.values()].some(value => value.includes('配对测试专用项目')));
  click('companion-disconnect');
  await Promise.resolve();
  await Promise.resolve();
  assert.doesNotMatch(app.innerHTML, /配对测试专用项目/);
  assert.match(app.innerHTML, /在线演示 · 连接本地助手/);
  assert.equal(JSON.parse(localStorage.getItem('research-trail:companion:v1')).token, '');
});

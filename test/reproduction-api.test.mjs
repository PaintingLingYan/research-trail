import './test-env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { readSyncEvent } from '../lib/sync-queue.mjs';

test('reproduction API handles CRUD and durable sync without listening on a port', async t => {
  const base = path.resolve(tmpdir());
  const prefix = 'research-reproduction-test-';
  const folder = await mkdtemp(path.join(base, prefix));
  t.after(async () => {
    if (path.dirname(folder) === base && path.basename(folder).startsWith(prefix)) await rm(folder, { recursive: true });
  });
  const previousDir = process.env.RESEARCH_DATA_DIR;
  process.env.RESEARCH_DATA_DIR = folder;
  const { createServer } = await import('../server.mjs');
  if (previousDir === undefined) delete process.env.RESEARCH_DATA_DIR;
  else process.env.RESEARCH_DATA_DIR = previousDir;
  const server = await createServer({ disableMonitor: true });
  t.after(() => server.emit('close'));
  assert.equal(server.listening, false);
  const handler = server.listeners('request')[0];

  async function call(url, payload, expected = 200) {
    const request = Object.assign(Readable.from(payload === undefined ? [] : [Buffer.from(JSON.stringify(payload))]),
      { url, method: payload === undefined ? 'GET' : 'POST', headers: { host: 'localhost' } });
    const response = {
      writeHead(code) { this.code = code; this.headersSent = true; },
      end(body) { this.body = JSON.parse(body); },
      setHeader() {},
    };
    await handler(request, response);
    assert.equal(response.code, expected, JSON.stringify(response.body));
    return response.body;
  }
  const state = await call('/api/state');
  const projectId = state.activeProjectId;
  const save = await call('/api/reproductions/save', { projectId, title: 'Manual paper', template: 'blank' });
  const reproductionId = save.reproductionId;
  const payload = (fields = {}) => ({ projectId, reproductionId, ...fields });
  const appended = await call('/api/reproductions/apply-template', payload({ template: 'general' }));
  assert.equal(appended.added, 6);
  const target = await call('/api/reproductions/target', payload({ name: 'Table 1', metric: 'auc', paperValue: .71, variantId: 'base' }));
  const check = await call('/api/reproductions/check', payload({ targetId: target.itemId, group: '数据与划分', name: '本地条目', status: 'pending' }));
  const edited = await call('/api/reproductions/check', payload({ id: check.itemId, status: 'good', note: '人工核对' }));
  assert.equal(edited.state.projects[0].reproductions[0].checks.at(-1).manualLocked, true);
  await call('/api/reproductions/target', payload({ id: target.itemId, variantId: 'missing' }), 400);
  const removed = await call('/api/reproductions/target', payload({ id: target.itemId, delete: true }));
  assert.ok(!removed.state.projects[0].reproductions[0].checks.some(c => c.id === check.itemId));
  await call('/api/reproductions/delete', payload());
  const skipped = await call('/api/sync/events', { kind: 'reproduction', input: { projectId, title: 'Manual paper' } }, 202);

  async function receipt(id) {
    for (let i = 0; i < 100; i++) {
      const event = await readSyncEvent(folder, id);
      if (event.status === 'applied') return event.receipt;
      await delay(15);
    }
    throw new Error('No durable sync receipt');
  }
  assert.equal((await receipt(skipped.id)).skipped, 'deleted');
  const syncInput = { projectId, key: 'paper-ai', title: 'AI paper', targets: [{ key: 'table1', name: 'Table 1', metric: 'auc', paperValue: .7 }] };
  const queued = await call('/api/sync/events', { kind: 'reproduction', input: syncInput }, 202);
  const synced = await receipt(queued.id);
  const next = await call('/api/state');
  assert.equal(next.projects[0].reproductions[0].id, synced.reproductionId);
  assert.equal(next.projects[0].reproductions[0].targets[0].paperValue, .7);
  assert.equal(next.events.filter(event => event.syncEventId === queued.id).length, 1);
  assert.equal(next.deletedReproductions[0].reproduction.id, reproductionId);

  const file = path.join(folder, 'paper.json');
  await writeFile(file, JSON.stringify({ ...syncInput, key: 'another-ai-paper', title: 'Another paper' }));
  const cli = fileURLToPath(new URL('../scripts/sync-reproduction.mjs', import.meta.url));
  const invoke = flag => spawnSync(process.execPath, [cli, file, flag], { env: { ...process.env, RESEARCH_DATA_DIR: folder }, encoding: 'utf8' });
  const stateFile = path.join(folder, 'state.json');
  const before = await readFile(stateFile, 'utf8');
  const preview = invoke('--dry-run');
  assert.equal(preview.status, 0, preview.stderr);
  assert.equal(JSON.parse(preview.stdout).targets, 1);
  assert.equal(await readFile(stateFile, 'utf8'), before);
  const submission = invoke('--queue-only');
  assert.equal(submission.status, 0, submission.stderr);
  const event = await readSyncEvent(folder, JSON.parse(submission.stdout).id);
  assert.equal(event.kind, 'reproduction');
  assert.equal(event.input.key, 'another-ai-paper');
});

import http from 'node:http';
import { readFile, writeFile, mkdir, rename, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { demoBundle, templateBundle } from './lib/demo.mjs';
import { validateBundle, mergeImport, migrateProjects, renameProject, deleteProject, restoreProject, editVariant, digest, stamp, saveMetricProfile } from './lib/model.mjs';
import { initializeSubtasks, saveSubtask, deleteSubtask, deleteTaskExperiment, readSubtask, monitorSources } from './lib/subtasks.mjs';
import { createMonitor } from './lib/monitor.mjs';
import {scanCandidates,addSource,readSources,publishCandidate} from './lib/discovery.mjs';
import {createSyncQueue, enqueueSync, applySubtaskSync, applyReproductionSync} from './lib/sync-queue.mjs';
import {applyReproductionOperation} from './lib/reproductions.mjs';
import { loadCompanionConfig, saveCompanionOrigins, rotateCompanionToken, isAllowedCompanionOrigin, validateCompanionToken } from './lib/companion.mjs';
import { refreshSSHAliases } from './lib/subtasks.mjs';
import {sameMonitorBinding} from './lib/run-journal.mjs';

const root = path.dirname(fileURLToPath(import.meta.url));
const publicDir = path.join(root, 'public');
const dataDir = path.resolve(process.env.RESEARCH_DATA_DIR || path.join(root, 'work', 'data'));
const statePath = path.join(dataDir, 'state.json');
let state;
let queue = Promise.resolve();

async function initialState() {
  await mkdir(dataDir, { recursive: true });
  try {
    const saved = await readFile(statePath, 'utf8');
    const current = JSON.parse(saved);
    const migrated = migrateProjects(current);
    if (migrated !== current) {
      await writeFile(path.join(dataDir, `backup-before-projects-v2-${Date.now()}-${randomUUID()}.json`), saved, { encoding: 'utf8', flag: 'wx' });
      await save(migrated);
    }
    return migrated;
  } catch (error) {
    if (error.code !== 'ENOENT') throw new Error(`无法读取本地记录，原文件保持不变：${error.message}`);
    const demo = validateBundle(demoBundle());
    const first = {
      schemaVersion: 1, projectLayoutVersion: 2, revision: 1, activeProjectId: demo.id, projects: [demo],
      imports: [{ id: randomUUID(), fingerprint: digest(demo), projectId: demo.id, importedAt: stamp() }],
      notes: [
        { id: 'demo-note-1', projectId: demo.id, variantId: 'pretrain', type: 'observation',
          body: '演示判断：前四折显示改善，还需要等第五折再决定是否继续这条路线。',
          snapshotIds: ['s-context', 's-pre-partial'], createdAt: '2026-11-08T16:10:00+08:00', author: '演示记录' },
        { id: 'demo-note-2', projectId: demo.id, variantId: 'pretrain', type: 'question',
          body: '演示问题：完整结果与阶段性结果方向不同。下一步先核对逐折变化，再考虑是否补充重复运行。',
          snapshotIds: ['s-context', 's-pre-full'], createdAt: '2026-11-08T18:20:00+08:00', author: '演示记录' },
      ],
      events: [],
    };
    await save(first);
    return first;
  }
}
async function save(next) {
  const temp = path.join(dataDir, `state-${randomUUID()}.tmp`);
  await writeFile(temp, JSON.stringify(next, null, 2), { encoding: 'utf8', flag: 'wx' });
  await rename(temp, statePath);
}
function json(res, code, body) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}
async function body(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > 15 * 1024 * 1024) throw new Error('导入内容超过 15 MB。请仅导入元数据，按课题分批处理。');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('无法解析 JSON，请检查文件格式。'); }
}
async function mutate(fn) {
  const result = queue.then(async () => {
    const next = structuredClone(state);
    const result = await fn(next);
    await save(result.state || next);
    state = result.state || next;
    return result;
  });
  queue = result.catch(() => {});
  return result;
}

export async function createServer(options = {}) {
  state = await initialState();
  if (initializeSubtasks(state)) { state.revision++; await save(state); }
  const instanceId = randomUUID();
  const monitor = createMonitor({ getState: () => state, dataDir, ...options.monitor });
  const sync = createSyncQueue({dataDir, apply:async event => {
    if (event.kind === 'subtask') {
      const result = await mutate(s => applySubtaskSync(s,event));
      const task = state.projects.find(p=>p.id===event.input.projectId)?.subtasks.find(t=>t.id===result.task.id);
      if (!task || (event.input.monitors || []).some(m=>!task.monitors.some(x=>sameMonitorBinding(x,m))))
        throw new Error('监控绑定回读未通过，将自动重试。');
      if (!options.disableMonitor) monitor.refresh().catch(console.error);
      return {projectId:event.input.projectId,taskId:task.id,bindingVerified:true};
    }
    if (event.kind === 'reproduction') return mutate(s => applyReproductionSync(s, event));
    if (event.kind === 'discovery-source') { await addSource(dataDir,event.input); return {published:true}; }
    if (event.kind === 'discovery-candidate') { await publishCandidate(dataDir,event.input); return {published:true}; }
    throw new Error('同步类型无效。');
  }});
  let discoveryCache=[], discoveryFlight;
  if (!options.disableMonitor) await monitor.start();
  const server = http.createServer(async (req, res) => {
    try {
      const host = req.headers.host || '';
      if (!/^(127\.0\.0\.1|localhost|\[::1\])(:\d+)?$/.test(host)) return json(res, 403, { error: '仅允许本地访问。' });
      const origin = req.headers.origin;

      res.setHeader('X-Content-Type-Options', 'nosniff');
      res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; connect-src 'self'; frame-ancestors 'none'; object-src 'none'; base-uri 'self'");
      const url = new URL(req.url, `http://${host}`);
      if (origin && origin !== `http://${host}`) {
        const config = await loadCompanionConfig(dataDir);
        if (!isAllowedCompanionOrigin(config, origin)) {
          return json(res, 403, { error: '该来源尚未加入本地助手信任白名单。' });
        }
        res.setHeader('Vary', 'Origin, Access-Control-Request-Private-Network');
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type, X-Research-Trail-Token');
        res.setHeader('Access-Control-Allow-Private-Network', 'true');
        if (url.pathname.startsWith('/api/companion')) return json(res, 403, { error: '请在本机研迹管理配对设置。' });
        if (!url.pathname.startsWith('/api/')) return json(res, 403, { error: '跨来源仅开放本地助手 API。' });
        if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
        const authenticated = validateCompanionToken(config, req.headers['x-research-trail-token']);
        if (req.method === 'GET' && url.pathname === '/api/health') {
          return json(res, 200, { application: 'research-trail', version: '0.1.1', companion: true, authenticated });
        }
        if (!authenticated) return json(res, 401, { error: '配对口令无效或已更新，请在本机研迹重新复制。' });
      }
      if (req.method === 'GET' && url.pathname === '/api/companion') return json(res, 200, await loadCompanionConfig(dataDir));
      if (req.method === 'POST' && url.pathname === '/api/companion/origins') return json(res, 200, await saveCompanionOrigins(dataDir, await body(req)));
      if (req.method === 'POST' && url.pathname === '/api/companion/rotate') return json(res, 200, await rotateCompanionToken(dataDir));
      if (req.method === 'GET' && url.pathname === '/api/monitor/aliases') return json(res, 200, refreshSSHAliases());
      if (req.method === 'GET' && url.pathname === '/api/health') return json(res, 200, {
        application: 'research-trail', version: '0.1.1', instanceId, pid: process.pid,
        serviceSession:process.env.RESEARCH_SERVICE_SESSION || null,
        supervisorPid:Number(process.env.RESEARCH_SUPERVISOR_PID) || null,
      });
      if (req.method === 'GET' && url.pathname === '/api/sync') return json(res,200,await sync.snapshot());
      if (req.method === 'POST' && url.pathname === '/api/sync/retry') {
        sync.drain().catch(console.error);
        return json(res,202,{accepted:true});
      }
      if (req.method === 'POST' && url.pathname === '/api/sync/events') {
        const input=await body(req), event=await enqueueSync(dataDir,input.kind,input.input);
        sync.drain().catch(console.error);
        return json(res,202,{id:event.id,status:event.status});
      }
      if (req.method === 'GET' && url.pathname === '/api/state') return json(res, 200, state);
      if (req.method === 'GET' && url.pathname === '/api/discovery/sources') return json(res,200,await readSources(dataDir));
      if (req.method === 'POST' && url.pathname === '/api/discovery/sources') return json(res,200,await addSource(dataDir,await body(req)));
      if (req.method === 'POST' && url.pathname === '/api/discovery/candidates') return json(res,200,await publishCandidate(dataDir,await body(req)));
      if (req.method === 'GET' && url.pathname === '/api/discovery') {
        discoveryFlight ||= scanCandidates(dataDir,state,options.discoveryCollector).finally(()=>{discoveryFlight=null;});
        const result=await discoveryFlight;discoveryCache=result.candidates;
        return json(res,200,{...result,candidates:result.candidates.map(({bundle,...c})=>({...c,variants:bundle.project.variants.length,runs:bundle.project.runs.length,snapshots:bundle.project.snapshots.length,preview:bundle.project.runs.map(r=>({name:r.name,path:r.path,state:r.state}))}))});
      }
      if (req.method === 'POST' && url.pathname === '/api/discovery/import') {
        const input=await body(req),candidate=discoveryCache.find(c=>c.id===input.id);
        if(!candidate)throw new Error('候选已过期，请重新识别。');
        const result=await mutate(s=>{
          const active=s.activeProjectId,merged=mergeImport(s,candidate.bundle,input.targetProjectId || candidate.targetProjectId || '',input.createNewProject===true);
          initializeSubtasks(merged.state);merged.state.activeProjectId=active;return merged;
        });
        discoveryCache=discoveryCache.filter(c=>c.id!==candidate.id);
        return json(res,200,{state,projectId:result.projectId,duplicate:result.duplicate});
      }
      if (req.method === 'GET' && url.pathname === '/api/workspace') {
        const p = state.projects.find(p => p.id === url.searchParams.get('projectId'));
        if (!p) return json(res, 404, { error: '项目不存在。' });
        return json(res, 200, { projectId: p.id, revision:state.revision, subtasks: p.subtasks || [], metricProfile:p.metricProfile,
          monitor: monitor.snapshot(), sync:await sync.snapshot() });
      }
      if (req.method === 'POST' && url.pathname === '/api/monitor/refresh') {
        monitor.refresh().catch(console.error);
        return json(res, 202, { accepted: true, monitor: monitor.snapshot() });
      }
      if (req.method === 'GET' && url.pathname === '/api/monitor/sources') return json(res, 200, monitorSources(state));
      const reproductionOperation = /^\/api\/reproductions\/(save|delete|apply-template|target|check)$/.exec(url.pathname);
      if (req.method === 'POST' && reproductionOperation) {
        const input = await body(req);
        const result = await mutate(s => applyReproductionOperation(s, reproductionOperation[1], input));
        return json(res, 200, { ...result, state });
      }
      if (req.method === 'POST' && url.pathname === '/api/subtasks') {
        const input = await body(req);
        const result = await mutate(s => saveSubtask(s, input.projectId, input));
        if (!options.disableMonitor) monitor.refresh().catch(console.error);
        return json(res, 200, { ...result, state });
      }
      if (req.method === 'POST' && url.pathname === '/api/subtasks/delete') {
        const input=await body(req);
        await mutate(s=>{deleteSubtask(s,input.projectId,input.id);return {};});
        return json(res,200,state);
      }
      if (req.method === 'POST' && url.pathname === '/api/subtasks/read') {
        const input=await body(req);
        await mutate(s=>{readSubtask(s,input.projectId,input.id,input.keys,monitor.snapshot().sources);return {};});
        return json(res,200,state);
      }
      if (req.method === 'POST' && url.pathname === '/api/subtasks/experiments/delete') {
        const input=await body(req);
        await mutate(s=>{deleteTaskExperiment(s,input.projectId,input.id,input.key,monitor.snapshot().sources);return {};});
        return json(res,200,state);
      }
      if (req.method === 'GET' && url.pathname === '/api/template') return json(res, 200, templateBundle());
      if (req.method === 'GET' && url.pathname === '/api/demo') return json(res, 200, demoBundle());
      if (req.method === 'POST' && url.pathname === '/api/import') {
        const input = await body(req);
        const result = await mutate(s => {
          const activeProjectId = s.activeProjectId;
          const merged = mergeImport(s, input, input.targetProjectId || '');
          initializeSubtasks(merged.state);
          if (input.preserveActiveProject) {
            merged.state.activeProjectId = activeProjectId;
            merged.projectId = merged.projectId || merged.state.activeProjectId;
          }
          return merged;
        });
        return json(res, 200, { duplicate: result.duplicate, projectId: result.projectId, state });
      }
      if (req.method === 'POST' && url.pathname === '/api/projects/rename') {
        const input = await body(req);
        await mutate(s => ({ state: renameProject(s, input.projectId, input.name) }));
        return json(res, 200, state);
      }
      if (req.method === 'POST' && url.pathname === '/api/projects/metric-profile') {
        const input=await body(req);
        await mutate(s=>{saveMetricProfile(s,input.projectId,input);return {};});
        return json(res,200,state);
      }
      if (req.method === 'POST' && url.pathname === '/api/projects/delete') {
        const input = await body(req);
        await mutate(s => ({ state: deleteProject(s, input.projectId) }));
        return json(res, 200, state);
      }
      if (req.method === 'POST' && url.pathname === '/api/projects/restore') {
        const input = await body(req);
        await mutate(s => ({ state: restoreProject(s, input.id) }));
        return json(res, 200, state);
      }
      if (req.method === 'POST' && url.pathname === '/api/variants/edit') {
        const input = await body(req);
        await mutate(s => ({ state: editVariant(s, input.projectId, input.variantId, input) }));
        return json(res, 200, state);
      }
      if (req.method === 'POST' && url.pathname === '/api/notes') {
        const input = await body(req);
        if (typeof input.body !== 'string' || !input.body.trim() || input.body.length > 12000) throw new Error('判断内容需要 1—12000 个字符。');
        await mutate(s => {
          const p = s.projects.find(x => x.id === input.projectId);
          if (!p || !p.variants.some(v => v.id === input.variantId)) throw new Error('关联方案不存在。');
          const snaps = Array.isArray(input.snapshotIds) ? input.snapshotIds : [];
          if (!snaps.every(sid => p.snapshots.some(x => x.id === sid))) throw new Error('关联快照不存在。');
          const previous = input.revisesId ? s.notes.find(n => n.id === input.revisesId && n.projectId === p.id && n.variantId === input.variantId) : null;
          if (input.revisesId && !previous) throw new Error('原判断记录不存在。');
          s.notes.push({
            id: randomUUID(), projectId: p.id, variantId: input.variantId, body: input.body.trim(),
            type: ['observation', 'question', 'decision'].includes(input.type) ? input.type : 'observation',
            snapshotIds: snaps, createdAt: stamp(), author: '我', revisesId: previous?.id || null,
          });
          s.revision++;
          return {};
        });
        return json(res, 200, state);
      }
      if (req.method === 'POST' && url.pathname === '/api/settings') {
        const input = await body(req);
        await mutate(s => {
          const p = s.projects.find(x => x.id === input.projectId);
          if (!p) throw new Error('课题不存在。');
          if (input.baselineId && !p.variants.some(v => v.id === input.baselineId)) throw new Error('基准方案不存在。');
          if (input.baselineId) {
            s.events.push({ id: randomUUID(), type: 'baseline', projectId: p.id, at: stamp(), before: p.baselineId, after: input.baselineId });
            p.baselineId = input.baselineId;
          }
          s.activeProjectId = p.id;
          s.revision++;
          return {};
        });
        return json(res, 200, state);
      }
      if (req.method === 'POST' && url.pathname === '/api/parent') {
        const input = await body(req);
        await mutate(s => ({ state: editVariant(s, input.projectId, input.variantId, {
          name: s.projects.find(p => p.id === input.projectId)?.variants.find(v => v.id === input.variantId)?.name,
          summary: s.projects.find(p => p.id === input.projectId)?.variants.find(v => v.id === input.variantId)?.summary || '',
          parentId: input.parentId,
        }) }));
        return json(res, 200, state);
      }
      if (url.pathname.startsWith('/api/')) return json(res, 404, { error: '接口不存在。' });
      if (!['GET', 'HEAD'].includes(req.method)) return json(res, 405, { error: '不支持的请求方法。' });
      const pathname = decodeURIComponent(url.pathname);
      const target = path.resolve(publicDir, '.' + (pathname === '/' ? '/index.html' : pathname));
      if (!target.startsWith(publicDir + path.sep) || pathname.split('/').some(p => p.startsWith('.'))) return json(res, 403, { error: '禁止访问。' });
      let content;
      try {
        if (!(await stat(target)).isFile()) throw new Error();
        content = await readFile(target);
      } catch { return json(res, 404, { error: '文件不存在。' }); }
      const mime = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.json': 'application/json' }[path.extname(target)] || 'application/octet-stream';
      res.writeHead(200, { 'Content-Type': `${mime}; charset=utf-8`, 'Cache-Control': 'no-cache' });
      res.end(req.method === 'HEAD' ? undefined : content);
    } catch (error) {
      console.error('[request]', error.message);
      if (!res.headersSent) json(res, 400, { error: error.message });
      else res.end();
    }
  });
  await sync.start();
  server.on('close', () => { monitor.stop(); sync.stop(); });
  return server;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 4317);
  const server = await createServer({disableMonitor:process.env.RESEARCH_DISABLE_MONITOR==='1'});
  server.on('error', error => {
    console.error(error.code === 'EADDRINUSE' ? `端口 ${port} 已占用。请设置 PORT 后重试。` : error.message);
    process.exitCode = 1;
  });
  server.listen(port, '127.0.0.1', () => {
    console.log(`研迹 · 本地科研实验工作台\nLocal: http://127.0.0.1:${port}\nData: ${dataDir}\n仅本机访问；所有演示数据均为虚构。`);
  });
}
